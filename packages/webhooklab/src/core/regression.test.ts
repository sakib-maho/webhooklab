import { createHmac } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { customProvider } from "../providers/custom.js";
import { compileScenario } from "./plan.js";
import { runScenario } from "./runner.js";
import { SecretRegistry } from "./secrets.js";
import { createFixtureServer, listen as listenFixture, type FixtureState } from "../../../../apps/fixture-app/src/server.js";
import type { ScenarioDefinition, StateAdapter } from "./types.js";

const openServers: ReturnType<typeof createServer>[] = [];
afterEach(async () => Promise.all(openServers.splice(0).map((server) => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }))));

async function target(handler: (body: Buffer, headers: IncomingHttpHeaders, response: ServerResponse, path: string) => void): Promise<string> {
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => handler(Buffer.concat(chunks), request.headers, response, request.url ?? "/"));
  });
  openServers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no server address");
  return `http://127.0.0.1:${address.port}`;
}

const event = { id: "evt_reg", type: "test", data: { amount: 1 } };

describe("phase 1 regressions", () => {
  it("runs against the actual fixture app and detects duplicate business effects despite 2xx", async () => {
    const fixtureState: FixtureState = { effects: new Map(), received: [], requests: 0, inFlight: 0, peakInFlight: 0 };
    const server = createFixtureServer("fixture-secret", fixtureState);
    openServers.push(server);
    const baseUrl = await listenFixture(server);
    const registry = new SecretRegistry();
    registry.register("fixture-secret");
    const provider = customProvider({ id: "custom", secretRegistry: registry, hmac: { secret: "fixture-secret", header: "x-signature", prefix: "sha256=" } });
    const duplicateEvent = { ...event, data: { amount: 1, delayMs: 25 } };
    const scenario: ScenarioDefinition = { name: "fixture duplicate", deliveries: [{ kind: "duplicate", provider: "custom", event: duplicateEvent, count: 4, concurrency: 4 }], assertions: [{ kind: "state", name: "exactly one effect", adapter: "db", run(state, check) { check.equal((state as { count: number }).count, 1); } }] };
    const adapter: StateAdapter<{ count: number }> = { name: "db", async read() { return { count: fixtureState.effects.get(event.id) ?? 0 }; } };
    const result = await runScenario(scenario, { target: { baseUrl }, providers: { custom: provider }, state: { db: adapter }, secretRegistry: registry });
    expect(result.attempts.every((attempt) => attempt.status === 200)).toBe(true);
    expect(result.status).toBe("failed");
    expect(fixtureState.effects.get(event.id)).toBe(4);
    expect(fixtureState.peakInFlight).toBe(4);
  }, 10_000);

  it("exercises retries, reordered delivery, and ambiguous timeout against the fixture app", async () => {
    const fixtureState: FixtureState = { effects: new Map(), received: [], requests: 0, inFlight: 0, peakInFlight: 0 };
    const server = createFixtureServer("fixture-secret", fixtureState);
    openServers.push(server);
    const baseUrl = await listenFixture(server);
    const registry = new SecretRegistry();
    const provider = customProvider({ id: "custom", secretRegistry: registry, hmac: { secret: "fixture-secret", header: "x-signature", prefix: "sha256=" } });
    const config = { target: { baseUrl }, providers: { custom: provider }, secretRegistry: registry };
    const retried = await runScenario({ name: "fixture retry", deliveries: [{ kind: "single", provider: "custom", event: { id: "retry-me", type: "test", data: { failFirst: true } }, retry: { maxAttempts: 2, delaysMs: [1], on: ["status_5xx"] } }] }, config);
    expect(retried.attempts.map((attempt) => attempt.status)).toEqual([503, 200]);
    expect(fixtureState.effects.get("retry-me")).toBe(2);

    await runScenario({ name: "fixture sequence", deliveries: [{ kind: "sequence", provider: "custom", events: ["one", "two", "three"].map((id) => ({ id, type: "test", data: null })), order: [2, 0, 1] }] }, config);
    expect(fixtureState.received.slice(-3)).toEqual(["three", "one", "two"]);

    const timedOut = await runScenario({ name: "fixture timeout", deliveries: [{ kind: "single", provider: "custom", event: { id: "uncertain", type: "test", data: { delayMs: 100 } }, timeoutMs: 25 }] }, config);
    expect(timedOut.attempts[0]).toMatchObject({ outcome: "timeout", ambiguous: true });
    await new Promise((resolve) => setTimeout(resolve, 125));
    expect(fixtureState.effects.get("uncertain")).toBe(1);
  }, 10_000);

  it("changed_body mutation sends bytes that do not match the original signature", () => {
    const secret = "mutation-secret";
    const provider = customProvider({ id: "custom", hmac: { secret, header: "x-signature" } });
    const encoded = provider.encode(event);
    const signed = provider.sign(encoded, new Date(0), { kind: "changed_body" });
    const expectedForSentBody = createHmac("sha256", secret).update(signed.body).digest("hex");
    const expectedForOriginal = createHmac("sha256", secret).update(encoded.body).digest("hex");
    expect(Buffer.from(signed.body).equals(Buffer.from(encoded.body))).toBe(false);
    expect(signed.headers["x-signature"]).toBe(expectedForOriginal);
    expect(signed.headers["x-signature"]).not.toBe(expectedForSentBody);
  });

  it("detaches caller-owned HMAC bytes without freezing the input", () => {
    const secret = Uint8Array.from([1, 2, 3, 4]);
    const provider = customProvider({ id: "custom", hmac: { secret, header: "x-signature" } });
    expect(Object.isFrozen(secret)).toBe(false);
    secret.fill(9);
    const encoded = provider.encode(event);
    const signed = provider.sign(encoded, new Date(0));
    const expected = createHmac("sha256", Uint8Array.from([1, 2, 3, 4])).update(encoded.body).digest("hex");
    expect(signed.headers["x-signature"]).toBe(expected);
  });

  it("redacts a custom provider signature header and its digest from reports", async () => {
    const secret = "custom-header-canary";
    let digest = "";
    const baseUrl = await target((body, _headers, response) => {
      digest = createHmac("sha256", secret).update(body).digest("hex");
      response.writeHead(200).end();
    });
    const scenario: ScenarioDefinition = { name: "custom header", deliveries: [{ kind: "single", provider: "custom", event }] };
    const registry = new SecretRegistry();
    registry.register(secret);
    const result = await runScenario(scenario, { target: { baseUrl }, providers: { custom: customProvider({ id: "custom", hmac: { secret, header: "X-Signature", prefix: "sha256=" }, secretRegistry: registry }) }, secretRegistry: registry });
    const report = JSON.stringify(result);
    expect(digest).not.toBe("");
    expect(report).not.toContain(digest);
    expect(report).not.toContain(secret);
    expect(result.attempts[0]?.headers["x-signature"]).toBe("[REDACTED]");
  });

  it("does not send any request when the signal is already aborted", async () => {
    let requests = 0;
    const baseUrl = await target((_body, _headers, response) => { requests += 1; response.writeHead(200).end(); });
    const controller = new AbortController();
    controller.abort();
    const scenario: ScenarioDefinition = { name: "pre-aborted", deliveries: [{ kind: "duplicate", provider: "custom", event, count: 3 }] };
    const result = await runScenario(scenario, { target: { baseUrl }, providers: { custom: customProvider({ id: "custom" }) } }, { signal: controller.signal });
    expect(requests).toBe(0);
    expect(result.status).toBe("failed");
  });

  it("never reports an aborted run as passed", async () => {
    const baseUrl = await target((_body, _headers, response) => { setTimeout(() => response.writeHead(200).end(), 200); });
    const controller = new AbortController();
    const scenario: ScenarioDefinition = { name: "abort status", deliveries: [{ kind: "single", provider: "custom", event }] };
    const pending = runScenario(scenario, { target: { baseUrl }, providers: { custom: customProvider({ id: "custom" }) } }, { signal: controller.signal });
    setTimeout(() => controller.abort(), 10);
    const result = await pending;
    expect(result.attempts.map((attempt) => attempt.outcome)).toEqual(["aborted"]);
    expect(result.status).toBe("failed");
  }, 10_000);

  it("cancels a pending retry backoff promptly", async () => {
    const baseUrl = await target((_body, _headers, response) => response.writeHead(503).end());
    const controller = new AbortController();
    const scenario: ScenarioDefinition = { name: "abort retry wait", deliveries: [{ kind: "single", provider: "custom", event, retry: { maxAttempts: 2, delaysMs: [5_000], on: ["status_5xx"] } }] };
    setTimeout(() => controller.abort(), 25);
    const started = performance.now();
    const result = await runScenario(scenario, { target: { baseUrl }, providers: { custom: customProvider({ id: "custom" }) } }, { signal: controller.signal });
    expect(performance.now() - started).toBeLessThan(500);
    expect(result.attempts).toHaveLength(1);
    expect(result.status).toBe("failed");
  });

  it("delivers sequences in planned order under default concurrency", async () => {
    const received: string[] = [];
    const baseUrl = await target((body, _headers, response) => {
      const id = (JSON.parse(body.toString("utf8")) as { id: string }).id;
      // Earlier events answer slower: concurrent dispatch would still be in order, but awaited
      // completion order proves the runner waits for each sequence step before the next.
      setTimeout(() => { received.push(id); response.writeHead(204).end(); }, id === "evt_1" ? 60 : 0);
    });
    const events = [{ id: "evt_1", type: "x", data: null }, { id: "evt_2", type: "x", data: null }, { id: "evt_3", type: "x", data: null }];
    const scenario: ScenarioDefinition = { name: "ordered", deliveries: [{ kind: "sequence", provider: "custom", events, order: [0, 2, 1] }] };
    await runScenario(scenario, { target: { baseUrl }, providers: { custom: customProvider({ id: "custom" }) } });
    expect(received).toEqual(["evt_1", "evt_3", "evt_2"]);
  }, 10_000);

  it("uses a custom provider's default path unless the scenario overrides it", async () => {
    const paths: string[] = [];
    const baseUrl = await target((_body, _headers, response, path) => { paths.push(path); response.writeHead(204).end(); });
    const provider = customProvider({ id: "custom", path: "/provider-hook" });
    const scenario: ScenarioDefinition = { name: "provider path", deliveries: [
      { kind: "single", provider: "custom", event },
      { kind: "single", provider: "custom", event, path: "/scenario-hook" },
    ] };
    await runScenario(scenario, { target: { baseUrl }, providers: { custom: provider } });
    expect(paths).toEqual(["/provider-hook", "/scenario-hook"]);
  });

  it("settles one delivery group before starting the next without fixed wall-clock gaps", async () => {
    const log: string[] = [];
    const baseUrl = await target((body, _headers, response) => {
      const id = (JSON.parse(body.toString("utf8")) as { id: string }).id;
      log.push(`start:${id}`);
      setTimeout(() => { log.push(`end:${id}`); response.writeHead(200).end(); }, id === "a" ? 50 : 0);
    });
    const scenario: ScenarioDefinition = { name: "groups", deliveries: [
      { kind: "duplicate", provider: "custom", event: { id: "a", type: "x", data: null }, count: 2 },
      { kind: "duplicate", provider: "custom", event: { id: "b", type: "x", data: null }, count: 2 },
    ] };
    const started = performance.now();
    await runScenario(scenario, { target: { baseUrl }, providers: { custom: customProvider({ id: "custom" }) } });
    expect(performance.now() - started).toBeLessThan(900);
    expect(log.indexOf("start:b")).toBeGreaterThan(log.lastIndexOf("end:a"));
  }, 10_000);

  it("honours duplicate concurrency as a dispatch bound", async () => {
    let inFlight = 0;
    let peak = 0;
    const baseUrl = await target((_body, _headers, response) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      setTimeout(() => { inFlight -= 1; response.writeHead(200).end(); }, 20);
    });
    const scenario: ScenarioDefinition = { name: "bounded", deliveries: [{ kind: "duplicate", provider: "custom", event, count: 6, concurrency: 2 }] };
    await runScenario(scenario, { target: { baseUrl }, providers: { custom: customProvider({ id: "custom" }) } });
    expect(peak).toBe(2);
  }, 10_000);

  it("rejects response assertions without expectedStatus and state assertions without adapter before any request", async () => {
    let requests = 0;
    const baseUrl = await target((_body, _headers, response) => { requests += 1; response.writeHead(200).end(); });
    const config = { target: { baseUrl }, providers: { custom: customProvider({ id: "custom" }) } };
    await expect(runScenario({ name: "r", deliveries: [{ kind: "single", provider: "custom", event }], assertions: [{ kind: "response", name: "no status" }] }, config)).rejects.toMatchObject({ code: "INVALID_SCENARIO" });
    await expect(runScenario({ name: "s", deliveries: [{ kind: "single", provider: "custom", event }], assertions: [{ kind: "state", name: "no adapter" }] }, config)).rejects.toMatchObject({ code: "INVALID_SCENARIO" });
    expect(requests).toBe(0);
  });

  it("fails a response assertion when no attempt produced a response", async () => {
    const controller = new AbortController();
    controller.abort();
    const scenario: ScenarioDefinition = { name: "vacuous", deliveries: [{ kind: "single", provider: "custom", event }], assertions: [{ kind: "response", name: "ok", expectedStatus: 200 }] };
    const result = await runScenario(scenario, { target: { baseUrl: "http://127.0.0.1:1" }, providers: { custom: customProvider({ id: "custom" }) } }, { signal: controller.signal });
    expect(result.status).toBe("failed");
  });

  it("does not follow or retry redirects", async () => {
    let calls = 0;
    let followed = 0;
    const landing = await target((_body, _headers, response) => { followed += 1; response.writeHead(200).end(); });
    const baseUrl = await target((_body, _headers, response) => { calls += 1; response.writeHead(307, { location: landing }).end(); });
    const scenario: ScenarioDefinition = { name: "redirect", deliveries: [{ kind: "single", provider: "custom", event, retry: { maxAttempts: 3, delaysMs: [0, 0], on: ["network_error", "status_5xx"] } }] };
    const result = await runScenario(scenario, { target: { baseUrl }, providers: { custom: customProvider({ id: "custom" }) } });
    expect(followed).toBe(0);
    expect(calls).toBe(1);
    expect(result.attempts).toHaveLength(1);
    expect(result.attempts[0]?.status).toBe(307);
  });

  it("bounds a hanging state adapter read by the assertion deadline", async () => {
    const baseUrl = await target((_body, _headers, response) => response.writeHead(200).end());
    let readAborted = false;
    const adapter: StateAdapter<number> = { name: "db", read: (context) => { context.signal.addEventListener("abort", () => { readAborted = true; }); return new Promise<number>(() => undefined); } };
    const scenario: ScenarioDefinition = { name: "hang", deliveries: [{ kind: "single", provider: "custom", event }], assertions: [{ kind: "state", name: "eventually", adapter: "db", timeoutMs: 50, intervalMs: 10, run: () => undefined }] };
    const result = await runScenario(scenario, { target: { baseUrl }, providers: { custom: customProvider({ id: "custom" }) }, state: { db: adapter } });
    expect(result.status).toBe("failed");
    expect(readAborted).toBe(true);
  }, 2_000);

  it("supports regex matching and eventual state assertions", async () => {
    const baseUrl = await target((_body, _headers, response) => response.writeHead(200).end());
    let reads = 0;
    const adapter: StateAdapter<{ label: string }> = { name: "db", async read() { reads += 1; return { label: reads < 3 ? "pending" : "ready-42" }; } };
    const scenario: ScenarioDefinition = { name: "eventual", deliveries: [{ kind: "single", provider: "custom", event }], assertions: [{ kind: "state", name: "becomes ready", adapter: "db", eventually: { timeoutMs: 500, intervalMs: 1 }, run(state, check) { const label = (state as { label: string }).label; const pattern = /^ready-\d+$/g; check.match(label, pattern); check.match(label, pattern); } }] };
    const result = await runScenario(scenario, { target: { baseUrl }, providers: { custom: customProvider({ id: "custom" }) }, state: { db: adapter } });
    expect(reads).toBe(3);
    expect(result.assertions[0]?.status).toBe("passed");
    expect(result.startedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("keeps thrown assertion errors as typed execution errors", async () => {
    const baseUrl = await target((_body, _headers, response) => response.writeHead(200).end());
    const adapter: StateAdapter<unknown> = { name: "db", async read() { return {}; } };
    const scenario: ScenarioDefinition = { name: "assertion error", deliveries: [{ kind: "single", provider: "custom", event }], assertions: [{ kind: "state", name: "throws", adapter: "db", run() { throw new Error("private assertion failure"); } }] };
    await expect(runScenario(scenario, { target: { baseUrl }, providers: { custom: customProvider({ id: "custom" }) }, state: { db: adapter } })).rejects.toMatchObject({ name: "WebhookLabExecutionError", code: "ASSERTION_EXECUTION_FAILED" });
  });

  it("plans explicit concurrency per delivery group", () => {
    const plan = compileScenario({ name: "p", deliveries: [
      { kind: "duplicate", provider: "custom", event, count: 3, concurrency: 2 },
      { kind: "sequence", provider: "custom", events: [event, { ...event, id: "evt_2" }], order: [1, 0] },
    ] });
    expect(plan.deliveries.map((delivery) => [delivery.groupIndex, delivery.concurrency, delivery.scheduledOffsetMs])).toEqual([[0, 2, 0], [0, 2, 0], [0, 2, 1], [1, 1, 0], [1, 1, 1]]);
  });

  it("redacts raw secrets, derived signatures, and their common encodings", () => {
    const registry = new SecretRegistry();
    const raw = "canary+secret/phase1";
    const derived = "deadbeef0123456789abcdef";
    registry.register(raw);
    registry.registerDerived(derived);
    const encodedForms = [
      raw,
      Buffer.from(raw, "utf8").toString("hex"),
      Buffer.from(raw, "utf8").toString("base64"),
      encodeURIComponent(Buffer.from(raw, "utf8").toString("base64")),
      encodeURIComponent(raw),
      derived,
      Buffer.from(derived, "utf8").toString("hex"),
      Buffer.from(derived, "utf8").toString("base64"),
      encodeURIComponent(Buffer.from(derived, "utf8").toString("base64")),
      encodeURIComponent(derived),
    ];
    for (const canary of encodedForms) expect(registry.redact(`diagnostic:${canary}:done`)).not.toContain(canary);
  });

  it("redacts registered canaries from report metadata and event identity fields", async () => {
    const secret = "output-channel-secret-canary";
    const registry = new SecretRegistry();
    registry.register(secret);
    const baseUrl = await target((_body, _headers, response) => response.writeHead(204).end());
    const hex = Buffer.from(secret).toString("hex");
    const base64 = Buffer.from(secret).toString("base64");
    const base64url = Buffer.from(secret).toString("base64url");
    const urlEncoded = encodeURIComponent(secret);
    const scenario: ScenarioDefinition = { name: urlEncoded, seed: base64, deliveries: [{ kind: "single", provider: "custom", event: { id: hex, type: "test", data: null } }], assertions: [{ kind: "response", name: base64url, expectedStatus: 200 }] };
    const result = await runScenario(scenario, { target: { baseUrl }, providers: { custom: customProvider({ id: "custom" }) }, secretRegistry: registry });
    const report = JSON.stringify(result);
    for (const canary of [secret, hex, base64, base64url, urlEncoded]) expect(report).not.toContain(canary);
  });

  it("uses Node strict deep equality semantics for state comparisons", async () => {
    const baseUrl = await target((_body, _headers, response) => response.writeHead(204).end());
    const adapter: StateAdapter<{ value: Date }> = { name: "db", async read() { return { value: new Date(0) }; } };
    const scenario: ScenarioDefinition = { name: "strict deep equality", deliveries: [{ kind: "single", provider: "custom", event }], assertions: [{ kind: "state", name: "date object differs from string", adapter: "db", run(state, check) { check.deepEqual(state.value, "1970-01-01T00:00:00.000Z"); } }] };
    const result = await runScenario(scenario, { target: { baseUrl }, providers: { custom: customProvider({ id: "custom" }) }, state: { db: adapter } });
    expect(result.assertions[0]?.status).toBe("failed");
  });

  it("reports assertion mismatches as failed results and infrastructure faults as typed errors", async () => {
    const baseUrl = await target((_body, _headers, response) => response.writeHead(204).end());
    const adapter: StateAdapter<{ count: number }> = { name: "db", async read() { return { count: 0 }; } };
    const result = await runScenario({ name: "assertion mismatch", deliveries: [{ kind: "single", provider: "custom", event }], assertions: [{ kind: "state", name: "count", adapter: "db", run(state, check) { check.equal((state as { count: number }).count, 1); } }] }, { target: { baseUrl }, providers: { custom: customProvider({ id: "custom" }) }, state: { db: adapter } });
    expect(result.status).toBe("failed");
    await expect(runScenario({ name: "unknown provider", deliveries: [{ kind: "single", provider: "missing", event }] }, { target: { baseUrl }, providers: {} })).rejects.toMatchObject({ name: "WebhookLabError", code: "INVALID_SCENARIO" });
  });

  it("keeps secret canaries out of typed execution errors", async () => {
    const secret = "error-channel-secret-canary";
    const registry = new SecretRegistry();
    registry.register(secret);
    const baseUrl = await target((_body, _headers, response) => response.writeHead(200).end());
    const adapter: StateAdapter<unknown> = { name: "db", async read() { throw new Error(`database ${secret}`); } };
    const scenario: ScenarioDefinition = { name: "secret error", deliveries: [{ kind: "single", provider: "custom", event }], assertions: [{ kind: "state", name: "state", adapter: "db", run() {} }] };
    let captured: unknown;
    try {
      await runScenario(scenario, { target: { baseUrl }, providers: { custom: customProvider({ id: "custom" }) }, state: { db: adapter }, secretRegistry: registry });
    } catch (error) {
      captured = error;
    }
    expect(captured).toMatchObject({ name: "WebhookLabExecutionError", code: "ASSERTION_EXECUTION_FAILED" });
    expect(String(captured)).not.toContain(secret);
  });

  it("uses the validated target default timeout when a delivery does not override it", async () => {
    const baseUrl = await target((_body, _headers, response) => { setTimeout(() => response.writeHead(200).end(), 150); });
    const result = await runScenario({ name: "default timeout", deliveries: [{ kind: "single", provider: "custom", event }] }, { target: { baseUrl, defaultTimeoutMs: 50 }, providers: { custom: customProvider({ id: "custom" }) } });
    expect(result.attempts[0]).toMatchObject({ outcome: "timeout", ambiguous: true });
  });
});

describe("pre-request scenario validation", () => {
  it("rejects a later unknown provider, origin-changing path, or unknown adapter before the first request", async () => {
    let requests = 0;
    const baseUrl = await target((_body, _headers, response) => { requests += 1; response.writeHead(200).end(); });
    const config = { target: { baseUrl }, providers: { custom: customProvider({ id: "custom" }) } };
    const valid = { kind: "single", provider: "custom", event } as const;
    await expect(runScenario({ name: "provider", deliveries: [valid, { ...valid, provider: "missing" }] }, config)).rejects.toMatchObject({ name: "WebhookLabError", code: "INVALID_SCENARIO" });
    await expect(runScenario({ name: "path", deliveries: [valid, { ...valid, path: "http://example.com/steal" }] }, config)).rejects.toMatchObject({ name: "WebhookLabError", code: "UNSAFE_TARGET" });
    await expect(runScenario({ name: "adapter", deliveries: [valid], assertions: [{ kind: "state", name: "x", adapter: "missing", run: () => undefined }] }, config)).rejects.toMatchObject({ name: "WebhookLabError", code: "INVALID_SCENARIO" });
    expect(requests).toBe(0);
  });

  it("rejects non-JSON event data with a typed error", () => {
    expect(() => compileScenario({ name: "bigint", deliveries: [{ kind: "single", provider: "custom", event: { ...event, data: 1n } }] })).toThrow(expect.objectContaining({ code: "INVALID_SCENARIO" }));
  });
});
