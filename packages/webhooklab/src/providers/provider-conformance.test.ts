import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer, type Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { github, verifyGitHubSignature } from "./github.js";
import { stripe, verifyStripeSignature } from "./stripe.js";
import { runScenario } from "../core/runner.js";
import { SecretRegistry } from "../core/secrets.js";
import type { ScenarioDefinition } from "../core/types.js";

const servers: Server[] = [];
afterEach(async () => Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }))));

// Independent synthetic golden constants. The receiver-side code below intentionally uses direct
// Node crypto operations rather than WebhookLab's provider verification exports.
const githubPublishedBody = Buffer.from("Hello, World!", "utf8");
const githubPublishedSecret = "It's a Secret to Everybody";
const githubPublishedSignature = "757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17";
const stripeBody = Buffer.from('{"id":"evt_golden","type":"invoice.paid","data":{"object":{"id":"in_1"}}}', "utf8");
const stripeSecret = "whsec_synthetic_fixture_only";
const stripeTimestamp = 1_700_000_000;
const stripeSignature = "01164149d15ad751cc0d1c6e22095fbfcfcece6fbb021f8537de21365800b74a";

function independentHmac(secret: string, message: Uint8Array): Buffer {
  return createHmac("sha256", secret).update(message).digest();
}

function independentVerify(body: Uint8Array, signature: string, secret: string): boolean {
  const supplied = Buffer.from(signature, "hex");
  const expected = independentHmac(secret, body);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

async function receiver(handler: (body: Buffer, headers: Record<string, string | string[] | undefined>, res: import("node:http").ServerResponse) => void): Promise<string> {
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => handler(Buffer.concat(chunks), request.headers, response));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no listener address");
  return `http://127.0.0.1:${address.port}`;
}

describe("provider signature conformance", () => {
  it("matches GitHub's published independent golden vector and detects a one-byte mutation", () => {
    expect(independentHmac(githubPublishedSecret, githubPublishedBody).toString("hex")).toBe(githubPublishedSignature);
    expect(verifyGitHubSignature(githubPublishedBody, `sha256=${githubPublishedSignature}`, githubPublishedSecret)).toBe(true);
    const changed = githubPublishedBody.slice(); changed[0] = (changed[0] ?? 0) ^ 1;
    expect(independentVerify(changed, githubPublishedSignature, githubPublishedSecret)).toBe(false);
    expect(verifyGitHubSignature(changed, `sha256=${githubPublishedSignature}`, githubPublishedSecret)).toBe(false);
  });

  it("matches a fixed independent Stripe golden vector and supports candidate v1 headers", () => {
    const input = Buffer.concat([Buffer.from(`${stripeTimestamp}.`, "utf8"), stripeBody]);
    expect(independentHmac(stripeSecret, input).toString("hex")).toBe(stripeSignature);
    const header = `v0=ignored,t=${stripeTimestamp},v1=${"0".repeat(64)},v1=${stripeSignature}`;
    expect(verifyStripeSignature(stripeBody, header, stripeSecret, { now: new Date(stripeTimestamp * 1_000) })).toBe(true);
    expect(verifyStripeSignature(stripeBody, header, stripeSecret, { now: new Date((stripeTimestamp + 301) * 1_000) })).toBe(false);
    expect(verifyStripeSignature(stripeBody, header, stripeSecret, { now: new Date((stripeTimestamp - 86_400) * 1_000) })).toBe(true);
    expect(verifyStripeSignature(stripeBody, header, stripeSecret, { now: new Date((stripeTimestamp + 301) * 1_000), toleranceSeconds: 0 })).toBe(true);
    const changed = stripeBody.slice(); changed[0] = (changed[0] ?? 0) ^ 1;
    expect(independentVerify(Buffer.concat([Buffer.from(`${stripeTimestamp}.`), changed]), stripeSignature, stripeSecret)).toBe(false);
  });

  it("is accepted by independent Stripe and GitHub loopback receivers with byte-exact bodies", async () => {
    const secret = "local-fixture-secret-11";
    const now = new Date("2026-01-02T03:04:05.000Z");
    let stripeBytes = Buffer.alloc(0); let githubBytes = Buffer.alloc(0);
    const stripeUrl = await receiver((body, headers, response) => {
      stripeBytes = body;
      const fields = Object.fromEntries(String(headers["stripe-signature"]).split(",").map((entry) => entry.split("="))) as Record<string, string>;
      const signedInput = Buffer.concat([Buffer.from(`${fields.t}.`), body]);
      const valid = independentVerify(signedInput, fields.v1 ?? "", secret);
      response.writeHead(valid ? 200 : 400).end();
    });
    const githubUrl = await receiver((body, headers, response) => {
      githubBytes = body;
      const signature = String(headers["x-hub-signature-256"] ?? "").replace(/^sha256=/, "");
      const valid = independentVerify(body, signature, secret) && headers["x-github-event"] === "issues" && headers["x-github-delivery"] === "evt_local";
      response.writeHead(valid ? 200 : 400).end();
    });
    const event = { id: "evt_local", type: "issues.opened", data: { title: "byte exact" } };
    const scenario = (provider: string): ScenarioDefinition => ({ name: "provider conformance", deliveries: [{ kind: "single", provider, event }] });
    const fixedClock = () => new Date(now.getTime());
    const stripeRun = await runScenario(scenario("stripe"), { target: { baseUrl: stripeUrl }, providers: { stripe: stripe({ secret, path: "/", secretRegistry: new SecretRegistry() }) } }, { clock: fixedClock });
    const githubRun = await runScenario(scenario("github"), { target: { baseUrl: githubUrl }, providers: { github: github({ secret, eventName: "issues", path: "/" }) } }, { clock: fixedClock });
    expect(stripeRun.attempts[0]?.status).toBe(200);
    expect(githubRun.attempts[0]?.status).toBe(200);
    expect(stripeRun.attempts[0]?.headers["stripe-signature"]).toBe("[REDACTED]");
    expect(githubRun.attempts[0]?.headers["x-hub-signature-256"]).toBe("[REDACTED]");
    expect(stripeBytes.toString("utf8")).toBe(JSON.stringify(event));
    expect(githubBytes).toEqual(stripeBytes);
  });

  it("preserves delivery identity on retries and samples a fresh Stripe timestamp per attempt", async () => {
    const secret = "retry-conformance-secret";
    const timestamps: string[] = []; const bodies: Buffer[] = []; let count = 0;
    const baseUrl = await receiver((body, headers, response) => {
      timestamps.push(String(headers["stripe-signature"]));
      bodies.push(body);
      count += 1; response.writeHead(count === 1 ? 503 : 200).end();
    });
    const scenario: ScenarioDefinition = { name: "retry identity", deliveries: [{ kind: "single", provider: "stripe", event: { id: "evt_retry", type: "invoice.paid", data: null }, retry: { maxAttempts: 2, delaysMs: [0], on: ["status_5xx"] } }] };
    const values = [new Date("2026-01-02T03:04:04Z"), new Date("2026-01-02T03:04:05Z"), new Date("2026-01-02T03:04:06Z")];
    const result = await runScenario(scenario, { target: { baseUrl }, providers: { stripe: stripe({ secret }) } }, { clock: () => values.shift() ?? new Date("2026-01-02T03:04:06Z") });
    expect(result.attempts.map((attempt) => attempt.attempt)).toEqual([1, 2]);
    expect(timestamps[0]).toContain("t=1767323045");
    expect(timestamps[1]).toContain("t=1767323046");
    expect(bodies[0]).toEqual(bodies[1]);
    expect((JSON.parse(bodies[1]?.toString("utf8") ?? "null") as { id: string }).id).toBe("evt_retry");
  });

  it("preserves GitHub delivery identity across concurrent duplicate deliveries", async () => {
    const deliveryIds: string[] = [];
    const bodyIds: string[] = [];
    const baseUrl = await receiver((body, headers, response) => {
      deliveryIds.push(String(headers["x-github-delivery"]));
      bodyIds.push((JSON.parse(body.toString("utf8")) as { id: string }).id);
      response.writeHead(200).end();
    });
    const scenario: ScenarioDefinition = { name: "GitHub duplicate identity", deliveries: [{ kind: "duplicate", provider: "github", event: { id: "evt_redelivered", type: "issues", data: null }, count: 3, concurrency: 3 }] };
    const result = await runScenario(scenario, { target: { baseUrl }, providers: { github: github({ secret: "identity-secret", eventName: "issues" }) } }, { clock: () => new Date("2026-01-01T00:00:00Z") });
    expect(result.attempts).toHaveLength(3);
    expect(deliveryIds).toEqual(["evt_redelivered", "evt_redelivered", "evt_redelivered"]);
    expect(bodyIds).toEqual(["evt_redelivered", "evt_redelivered", "evt_redelivered"]);
  });

  it("rejects stale GitHub mutation before delivery and redacts provider canaries", async () => {
    let requests = 0;
    const baseUrl = await receiver((_body, _headers, response) => { requests += 1; response.writeHead(200).end(); });
    const scenario: ScenarioDefinition = { name: "unsupported mutation", deliveries: [{ kind: "single", provider: "github", event: { id: "evt", type: "issues", data: null }, signature: { kind: "stale_timestamp", ageMs: 600_000 } }] };
    await expect(runScenario(scenario, { target: { baseUrl }, providers: { github: github({ secret: "secret", eventName: "issues" }) } })).rejects.toMatchObject({ code: "UNSUPPORTED_SIGNATURE_MUTATION" });
    expect(requests).toBe(0);
  });

  it("registers raw signature material and signature header values for redaction", () => {
    const registry = new SecretRegistry();
    const provider = github({ secret: "secret-canary-raw-32", eventName: "push", secretRegistry: registry });
    const event = provider.encode({ id: "evt", type: "push", data: null });
    const signed = provider.sign(event, new Date(0));
    for (const [name, value] of Object.entries(signed.headers)) {
      if (name === "x-hub-signature-256") registry.registerDerived(value);
    }
    const signature = signed.headers["x-hub-signature-256"] ?? "";
    expect(registry.redact(`secret-canary-raw-32 ${signature}`)).not.toContain("secret-canary-raw-32");
    expect(registry.redact(`secret-canary-raw-32 ${signature}`)).not.toContain(signature);
    expect(registry.redact(Buffer.from("secret-canary-raw-32").toString("hex"))).toContain("[REDACTED]");
  });

  it("supports applicable invalid-signature mutations and refuses stale Stripe timestamps", () => {
    const secret = "provider-mutation-secret";
    const fixed = new Date("2026-02-03T04:05:06Z");
    const stripeProvider = stripe({ secret });
    const githubProvider = github({ secret, eventName: "push" });
    const event = { id: "evt_mut", type: "push", data: { ref: "refs/heads/main" } };
    const stripeEncoded = stripeProvider.encode(event);
    const githubEncoded = githubProvider.encode(event);
    for (const kind of ["wrong_secret", "changed_body", "missing_header", "malformed_header"] as const) {
      const altered = stripeProvider.sign(stripeEncoded, fixed, { kind });
      expect(verifyStripeSignature(altered.body, altered.headers["stripe-signature"], secret, { now: fixed })).toBe(false);
      const alteredGitHub = githubProvider.sign(githubEncoded, fixed, { kind });
      expect(verifyGitHubSignature(alteredGitHub.body, alteredGitHub.headers["x-hub-signature-256"], secret)).toBe(false);
    }
    const stale = stripeProvider.sign(stripeEncoded, fixed, { kind: "stale_timestamp", ageMs: 301_000 });
    expect(verifyStripeSignature(stale.body, stale.headers["stripe-signature"], secret, { now: fixed })).toBe(false);
  });

  it("redacts raw, hex, base64, URL-encoded, and derived signatures from report fields", () => {
    const rawSecret = "canary secret/+ phrase";
    const derived = "sha256=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    const registry = new SecretRegistry();
    registry.register(rawSecret);
    registry.registerDerived(derived);
    const candidates = [
      rawSecret,
      Buffer.from(rawSecret).toString("hex"),
      Buffer.from(rawSecret).toString("base64"),
      encodeURIComponent(rawSecret),
      derived,
      Buffer.from(derived).toString("hex"),
      Buffer.from(derived).toString("base64"),
      encodeURIComponent(derived),
    ];
    for (const candidate of candidates) expect(registry.redact(`field=${candidate}`).includes(candidate)).toBe(false);
  });

  it("keeps secret canaries out of result JSON and typed execution errors", async () => {
    const secret = "output-canary/+ secret";
    const registry = new SecretRegistry();
    registry.register(secret);
    const baseUrl = await receiver((_body, headers, response) => {
      expect(headers["x-hub-signature-256"]).toBeDefined();
      response.writeHead(200).end();
    });
    const event = { id: secret, type: "push", data: { value: "safe" } };
    const scenario: ScenarioDefinition = { name: "sanitized output", deliveries: [{ kind: "single", provider: "github", event }] };
    const result = await runScenario(scenario, { target: { baseUrl }, providers: { github: github({ secret, eventName: "push", secretRegistry: registry }) }, secretRegistry: registry }, { clock: () => new Date("2026-01-01T00:00:00Z") });
    const serialized = JSON.stringify(result);
    for (const value of [secret, Buffer.from(secret).toString("hex"), Buffer.from(secret).toString("base64"), encodeURIComponent(secret)]) expect(serialized).not.toContain(value);
    expect(result.attempts[0]?.headers["x-hub-signature-256"]).toBe("[REDACTED]");

    const throwingProvider = { ...github({ secret, eventName: "push", secretRegistry: registry }), encode() { throw new Error(secret); } };
    const failure = await runScenario(scenario, { target: { baseUrl }, providers: { github: throwingProvider }, secretRegistry: registry }).catch((error: unknown) => error);
    expect(failure).toMatchObject({ name: "WebhookLabExecutionError", code: "EXECUTION_FAILED", message: "Webhook execution failed" });
    expect(String(failure)).not.toContain(secret);
  });
});
