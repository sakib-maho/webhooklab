import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { customProvider } from "../providers/custom.js";
import { runScenario } from "./runner.js";
import { validateConfig } from "./config.js";
import { SecretRegistry } from "./secrets.js";
import type { ScenarioDefinition, StateAdapter } from "./types.js";

const openServers: ReturnType<typeof createServer>[] = [];
afterEach(async () => Promise.all(openServers.splice(0).map((server) => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }))));

async function target(handler: (body: Buffer, headers: Record<string, string | string[] | undefined>, response: import("node:http").ServerResponse) => void): Promise<string> {
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => handler(Buffer.concat(chunks), request.headers, response));
  });
  openServers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no server address");
  return `http://127.0.0.1:${address.port}`;
}

function signedProvider(secret: string) {
  return customProvider({ id: "custom", hmac: { secret, header: "x-signature", prefix: "sha256=" }, headers: { "x-event-id": "evt_dup" } });
}

describe("runScenario loopback integration", () => {
  it("dispatches concurrent duplicates, preserves order, and detects duplicate side effects with all 2xx", async () => {
    const effects = new Map<string, number>();
    const baseUrl = await target((_body, headers, response) => {
      const event = String(headers["x-event-id"]);
      effects.set(event, (effects.get(event) ?? 0) + 1);
      response.writeHead(200).end("ok");
    });
    const adapter: StateAdapter<{ count: number }> = { name: "state", async read() { return { count: effects.get("evt_dup") ?? 0 }; } };
    const scenario: ScenarioDefinition = {
      name: "duplicate state catches bug",
      deliveries: [{ kind: "duplicate", provider: "custom", event: { id: "evt_dup", type: "test", data: null }, count: 5, concurrency: 5 }],
      assertions: [{ kind: "state", name: "exactly once", adapter: "state", run(state, check) { check.equal((state as { count: number }).count, 1, "duplicate side effect"); } }],
    };
    const result = await runScenario(scenario, { target: { baseUrl }, providers: { custom: signedProvider("test-secret") }, state: { state: adapter } });
    expect(result.attempts).toHaveLength(5);
    expect(result.attempts.every((attempt) => attempt.status === 200)).toBe(true);
    expect(result.status).toBe("failed");
    expect(result.assertions[0]?.status).toBe("failed");
  });

  it("marks timeout as ambiguous and retries deterministically", async () => {
    let calls = 0;
    const baseUrl = await target((_body, _headers, response) => {
      calls += 1;
      // Leave a wide margin over the client timeout so slower loopback stacks (notably Windows
      // CI) cannot deliver the first response before timeout classification is observed.
      setTimeout(() => response.writeHead(200).end("ok"), calls === 1 ? 1_000 : 0);
    });
    const scenario: ScenarioDefinition = {
      name: "timeout retry",
      deliveries: [{ kind: "single", provider: "custom", event: { id: "evt_timeout", type: "test", data: null }, timeoutMs: 250, retry: { maxAttempts: 2, delaysMs: [1], on: ["timeout"] } }],
    };
    const result = await runScenario(scenario, { target: { baseUrl }, providers: { custom: signedProvider("secret") } });
    expect(result.attempts.map((attempt) => attempt.outcome)).toEqual(["timeout", "response"]);
    expect(result.attempts[0]?.ambiguous).toBe(true);
  }, 10_000);

  it("retries selected 5xx outcomes and blocks remote targets", async () => {
    let count = 0;
    const baseUrl = await target((_body, _headers, response) => { count += 1; response.writeHead(count === 1 ? 503 : 200).end(); });
    const scenario: ScenarioDefinition = { name: "retry 5xx", deliveries: [{ kind: "single", provider: "custom", event: { id: "evt", type: "test", data: null }, retry: { maxAttempts: 2, delaysMs: [0], on: ["status_5xx"] } }] };
    const result = await runScenario(scenario, { target: { baseUrl }, providers: { custom: signedProvider("secret") } });
    expect(result.attempts.map((attempt) => attempt.status)).toEqual([503, 200]);
    await expect(runScenario(scenario, { target: { baseUrl: "http://example.com" }, providers: { custom: signedProvider("secret") } })).rejects.toMatchObject({ code: "UNSAFE_TARGET" });
  });

  it("delivers explicitly reordered event sequences in declaration order", async () => {
    const received: string[] = [];
    const baseUrl = await target((body, _headers, response) => {
      received.push((JSON.parse(body.toString("utf8")) as { id: string }).id);
      response.writeHead(204).end();
    });
    const provider = customProvider({ id: "custom", headers: { "x-sequence": "1" } });
    const scenario: ScenarioDefinition = { name: "reordered", deliveries: [{ kind: "sequence", provider: "custom", events: [{ id: "evt_1", type: "x", data: null }, { id: "evt_2", type: "x", data: null }, { id: "evt_3", type: "x", data: null }], order: [0, 2, 1] }] };
    const result = await runScenario(scenario, { target: { baseUrl }, providers: { custom: provider }, maxConcurrency: 1 });
    expect(received).toEqual(["evt_1", "evt_3", "evt_2"]);
    expect(result.status).toBe("passed");
  });

  it("sends an invalid signature mutation and receives application rejection", async () => {
    const baseUrl = await target((_body, headers, response) => {
      response.writeHead(typeof headers["x-signature"] === "string" && String(headers["x-signature"]).startsWith("sha256=") ? 200 : 401).end();
    });
    const scenario: ScenarioDefinition = { name: "invalid signature", deliveries: [{ kind: "single", provider: "custom", event: { id: "evt", type: "x", data: null }, signature: { kind: "missing_header" } }] };
    const result = await runScenario(scenario, { target: { baseUrl }, providers: { custom: customProvider({ id: "custom", hmac: { secret: "secret", header: "x-signature", prefix: "sha256=" } }) } });
    expect(result.attempts[0]?.status).toBe(401);
  });

  it("rejects redirects and redacts signature canaries", async () => {
    const secret = "raw-canary-secret";
    let sentBody = Buffer.alloc(0);
    const redirectTarget = await target((body, _headers, response) => { sentBody = body; response.writeHead(302, { location: "http://127.0.0.1:1/" }).end(); });
    const scenario: ScenarioDefinition = { name: "redirect", deliveries: [{ kind: "single", provider: "custom", event: { id: "evt", type: "test", data: null } }] };
    const result = await runScenario(scenario, { target: { baseUrl: redirectTarget }, providers: { custom: customProvider({ id: "custom", hmac: { secret, header: "authorization", prefix: "Bearer " } }) } });
    expect(result.attempts[0]?.outcome).toBe("response");
    expect(result.attempts[0]?.status).toBe(302);
    const report = JSON.stringify(result);
    expect(report).not.toContain(secret);
    expect(report).not.toContain(Buffer.from(secret).toString("hex"));
    const signature = createHmac("sha256", secret).update(sentBody).digest("hex");
    expect(sentBody.length).toBeGreaterThan(0);
    expect(report).not.toContain(signature);
  });

  it("validates unknown config keys before opening a socket", () => {
    expect(() => validateConfig({ target: { baseUrl: "http://127.0.0.1", mystery: true }, providers: {} })).toThrowError("Configuration is invalid");
  });

  it("validates schemes, remote-target opt-in, and redirect policy at the config boundary", () => {
    expect(() => validateConfig({ target: { baseUrl: "ftp://127.0.0.1" }, providers: {} })).toThrowError(expect.objectContaining({ code: "UNSAFE_TARGET" }));
    expect(() => validateConfig({ target: { baseUrl: "http://example.com" }, providers: {} })).toThrowError(expect.objectContaining({ code: "UNSAFE_TARGET" }));
    expect(() => validateConfig({ target: { baseUrl: "http://127.0.0.1", followRedirects: true }, providers: {} })).toThrowError(expect.objectContaining({ code: "UNSAFE_REDIRECTS" }));
    expect(() => validateConfig({ target: { baseUrl: "http://example.com", allowRemote: true }, providers: {} })).not.toThrow();
  });

  it("does not let response bodies or response headers leak into reports", async () => {
    const canary = "response-secret-canary";
    const baseUrl = await target((_body, _headers, response) => { response.writeHead(200, { "x-private": canary }).end(canary); });
    const scenario: ScenarioDefinition = { name: "response redaction", deliveries: [{ kind: "single", provider: "custom", event: { id: "evt", type: "x", data: null } }] };
    const result = await runScenario(scenario, { target: { baseUrl }, providers: { custom: signedProvider("secret") } });
    expect(JSON.stringify(result)).not.toContain(canary);
  });

  it("rejects a provider URL override that changes the origin", async () => {
    const baseUrl = await target((_body, _headers, response) => response.writeHead(204).end());
    const scenario: ScenarioDefinition = { name: "host override", deliveries: [{ kind: "single", provider: "custom", event: { id: "evt", type: "x", data: null }, path: "http://example.com/steal" }] };
    await expect(runScenario(scenario, { target: { baseUrl }, providers: { custom: signedProvider("secret") } })).rejects.toMatchObject({ code: "UNSAFE_TARGET" });
  });

  it("returns typed validation errors for malformed provider and delivery paths", async () => {
    let requests = 0;
    const baseUrl = await target((_body, _headers, response) => { requests += 1; response.writeHead(200).end(); });
    const event = { id: "evt", type: "x", data: null };
    const deliveryScenario: ScenarioDefinition = { name: "malformed delivery path", deliveries: [{ kind: "single", provider: "custom", event, path: "http://[" }] };
    await expect(runScenario(deliveryScenario, { target: { baseUrl }, providers: { custom: signedProvider("secret") } })).rejects.toMatchObject({ code: "UNSAFE_TARGET" });
    const providerScenario: ScenarioDefinition = { name: "malformed provider path", deliveries: [{ kind: "single", provider: "custom", event }] };
    await expect(runScenario(providerScenario, { target: { baseUrl }, providers: { custom: customProvider({ id: "custom", path: "http://[" }) } })).rejects.toMatchObject({ code: "INVALID_CONFIG" });
    expect(requests).toBe(0);
  });

  it("bounds maximum planned deliveries and concurrency", async () => {
    const baseUrl = await target((_body, _headers, response) => response.writeHead(204).end());
    const scenario: ScenarioDefinition = { name: "limit", deliveries: [{ kind: "duplicate", provider: "custom", event: { id: "evt", type: "x", data: null }, count: 3 }] };
    await expect(runScenario(scenario, { target: { baseUrl }, providers: { custom: signedProvider("secret") }, maxDeliveries: 2 })).rejects.toMatchObject({ code: "DELIVERY_LIMIT_EXCEEDED" });
  });

  it("cancels pending work and disposes each unique adapter once", async () => {
    const baseUrl = await target((_body, _headers, response) => { setTimeout(() => response.writeHead(200).end(), 200); });
    const controller = new AbortController();
    let disposed = 0;
    const adapter: StateAdapter<{ count: number }> = { name: "state", async read() { return { count: 0 }; }, async dispose() { disposed += 1; } };
    const scenario: ScenarioDefinition = { name: "cancel", deliveries: [{ kind: "duplicate", provider: "custom", event: { id: "evt", type: "x", data: null }, count: 20 }], assertions: [{ kind: "state", name: "check", adapter: "state", run(state, check) { check.equal((state as { count: number }).count, 0); } }] };
    const pending = runScenario(scenario, { target: { baseUrl }, providers: { custom: signedProvider("secret") }, state: { state: adapter }, maxConcurrency: 2 }, { signal: controller.signal });
    setTimeout(() => controller.abort(), 10);
    const result = await pending;
    expect(result.attempts.filter((attempt) => attempt.outcome === "aborted").length).toBeGreaterThan(0);
    expect(disposed).toBe(1);
  }, 10_000);

  it("keeps assertion diagnostics from serializing object or secret values", async () => {
    const baseUrl = await target((_body, _headers, response) => response.writeHead(200).end());
    const secret = "state-secret-canary";
    const adapter: StateAdapter<{ secret: string }> = { name: "state", async read() { return { secret }; } };
    const scenario: ScenarioDefinition = { name: "redacted state", deliveries: [{ kind: "single", provider: "custom", event: { id: "evt", type: "x", data: null } }], assertions: [{ kind: "state", name: "safe mismatch", adapter: "state", run(state, check) { check.equal((state as { secret: string }).secret, "different"); } }] };
    const result = await runScenario(scenario, { target: { baseUrl }, providers: { custom: signedProvider("secret") }, state: { state: adapter } });
    expect(JSON.stringify(result)).not.toContain(secret);
  });

  it("evaluates response status assertions against captured attempts", async () => {
    const baseUrl = await target((_body, _headers, response) => response.writeHead(202).end());
    const scenario: ScenarioDefinition = { name: "response assertion", deliveries: [{ kind: "single", provider: "custom", event: { id: "evt", type: "x", data: null } }], assertions: [{ kind: "response", name: "accepted status", expectedStatus: 200 }] };
    const result = await runScenario(scenario, { target: { baseUrl }, providers: { custom: signedProvider("secret") } });
    expect(result.status).toBe("failed");
    expect(result.assertions[0]?.message).toBe("response status did not match expected status");
  });

  it("surfaces adapter disposal failures as typed execution errors", async () => {
    const baseUrl = await target((_body, _headers, response) => response.writeHead(204).end());
    const adapter: StateAdapter<{ count: number }> = { name: "state", async read() { return { count: 1 }; }, async dispose() { throw new Error("sensitive disposal detail"); } };
    const scenario: ScenarioDefinition = { name: "cleanup", deliveries: [{ kind: "single", provider: "custom", event: { id: "evt", type: "x", data: null } }], assertions: [{ kind: "state", name: "check", adapter: "state", run() {} }] };
    const registry = new SecretRegistry();
    registry.register("sensitive disposal detail");
    let captured: unknown;
    try {
      await runScenario(scenario, { target: { baseUrl }, providers: { custom: signedProvider("secret") }, state: { state: adapter }, secretRegistry: registry });
    } catch (error) {
      captured = error;
    }
    expect(captured).toMatchObject({ name: "WebhookLabExecutionError", code: "CLEANUP_FAILED" });
    expect(String(captured)).not.toContain("sensitive disposal detail");
  });
});
