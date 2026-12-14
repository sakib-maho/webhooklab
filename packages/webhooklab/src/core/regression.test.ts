import { createHmac } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { customProvider } from "../providers/custom.js";
import { compileScenario } from "./plan.js";
import { runScenario } from "./runner.js";
import type { ScenarioDefinition, StateAdapter } from "./types.js";

const openServers: ReturnType<typeof createServer>[] = [];
afterEach(async () => Promise.all(openServers.splice(0).map((server) => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }))));

async function target(handler: (body: Buffer, headers: IncomingHttpHeaders, response: ServerResponse) => void): Promise<string> {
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

const event = { id: "evt_reg", type: "test", data: { amount: 1 } };

describe("phase 1 regressions", () => {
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

  it("redacts a custom provider signature header and its digest from reports", async () => {
    const secret = "custom-header-canary";
    let digest = "";
    const baseUrl = await target((body, _headers, response) => {
      digest = createHmac("sha256", secret).update(body).digest("hex");
      response.writeHead(200).end();
    });
    const scenario: ScenarioDefinition = { name: "custom header", deliveries: [{ kind: "single", provider: "custom", event }] };
    const result = await runScenario(scenario, { target: { baseUrl }, providers: { custom: customProvider({ id: "custom", hmac: { secret, header: "X-Signature", prefix: "sha256=" } }) } });
    const report = JSON.stringify(result);
    expect(digest).not.toBe("");
    expect(report).not.toContain(digest);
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
    const adapter: StateAdapter<number> = { name: "db", read: () => new Promise<number>(() => undefined) };
    const scenario: ScenarioDefinition = { name: "hang", deliveries: [{ kind: "single", provider: "custom", event }], assertions: [{ kind: "state", name: "eventually", adapter: "db", timeoutMs: 50, intervalMs: 10, run: () => undefined }] };
    const result = await runScenario(scenario, { target: { baseUrl }, providers: { custom: customProvider({ id: "custom" }) }, state: { db: adapter } });
    expect(result.status).toBe("failed");
  }, 2_000);

  it("plans explicit concurrency per delivery group", () => {
    const plan = compileScenario({ name: "p", deliveries: [
      { kind: "duplicate", provider: "custom", event, count: 3, concurrency: 2 },
      { kind: "sequence", provider: "custom", events: [event, { ...event, id: "evt_2" }], order: [1, 0] },
    ] });
    expect(plan.deliveries.map((delivery) => [delivery.groupIndex, delivery.concurrency, delivery.scheduledOffsetMs])).toEqual([[0, 2, 0], [0, 2, 0], [0, 2, 0], [1, 1, 0], [1, 1, 0]]);
  });
});
