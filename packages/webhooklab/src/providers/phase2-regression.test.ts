import { createHmac } from "node:crypto";
import { createServer, type Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { github, verifyGitHubSignature } from "./github.js";
import { stripe, verifyStripeSignature } from "./stripe.js";
import { runScenario } from "../core/runner.js";
import { SecretRegistry } from "../core/secrets.js";
import type { ScenarioDefinition, WebhookProvider } from "../core/types.js";

const servers: Server[] = [];
afterEach(async () => Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }))));

async function receiver(onRequest: (headers: Record<string, string | string[] | undefined>) => void = () => undefined): Promise<string> {
  const server = createServer((request, response) => {
    request.resume();
    request.on("end", () => { onRequest(request.headers); response.writeHead(200).end(); });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no listener address");
  return `http://127.0.0.1:${address.port}`;
}

const event = { id: "evt_p2", type: "invoice.paid", data: { n: 1 } };

describe("phase 2 regressions", () => {
  it("keeps Phase 1 providers that do not declare supported mutations working with signature mutations", async () => {
    let seen: string | undefined;
    const baseUrl = await receiver((headers) => { seen = String(headers["x-mutated"]); });
    const legacy: WebhookProvider = {
      id: "legacy",
      encode: (input) => ({ eventId: input.id, eventType: input.type, body: new TextEncoder().encode(JSON.stringify(input)), contentType: "application/json" }),
      sign: (encoded, _at, mutation) => ({ body: encoded.body, headers: { "content-type": "application/json", "x-mutated": mutation?.kind ?? "none" } }),
    };
    const scenario: ScenarioDefinition = { name: "legacy", deliveries: [{ kind: "single", provider: "legacy", event, signature: { kind: "missing_header" } }] };
    const result = await runScenario(scenario, { target: { baseUrl }, providers: { legacy } });
    expect(result.attempts[0]?.status).toBe(200);
    expect(seen).toBe("missing_header");
  });

  it("rejects uppercase hex digests like Stripe and GitHub receivers do", () => {
    const secret = "case-secret";
    const body = new TextEncoder().encode(JSON.stringify(event));
    const t = 1_700_000_000;
    const v1 = createHmac("sha256", secret).update(`${t}.`).update(body).digest("hex");
    const gh = createHmac("sha256", secret).update(body).digest("hex");
    expect(verifyStripeSignature(body, `t=${t},v1=${v1}`, secret, { now: new Date(t * 1_000) })).toBe(true);
    expect(verifyStripeSignature(body, `t=${t},v1=${v1.toUpperCase()}`, secret, { now: new Date(t * 1_000) })).toBe(false);
    expect(verifyGitHubSignature(body, `sha256=${gh}`, secret)).toBe(true);
    expect(verifyGitHubSignature(body, `sha256=${gh.toUpperCase()}`, secret)).toBe(false);
  });

  it("registers bare provider digests for redaction", () => {
    const secret = "bare-digest-secret";
    const at = new Date("2026-01-01T00:00:00Z");
    const stripeRegistry = new SecretRegistry();
    const stripeSigned = stripe({ secret, secretRegistry: stripeRegistry }).sign(stripe({ secret }).encode(event), at);
    const stripeDigest = /v1=([0-9a-f]{64})/.exec(stripeSigned.headers["stripe-signature"] ?? "")?.[1] ?? "";
    expect(stripeDigest).toHaveLength(64);
    expect(stripeRegistry.redact(`diag ${stripeDigest}`)).not.toContain(stripeDigest);
    const githubRegistry = new SecretRegistry();
    const githubProvider = github({ secret, eventName: "push", secretRegistry: githubRegistry });
    const githubDigest = (githubProvider.sign(githubProvider.encode(event), at).headers["x-hub-signature-256"] ?? "").slice("sha256=".length);
    expect(githubDigest).toHaveLength(64);
    expect(githubRegistry.redact(`diag ${githubDigest}`)).not.toContain(githubDigest);
  });

  it("rejects an invalid or throwing clock with a typed error and no request", async () => {
    let requests = 0;
    const baseUrl = await receiver(() => { requests += 1; });
    const config = { target: { baseUrl }, providers: { stripe: stripe({ secret: "clock-secret" }) } };
    const scenario: ScenarioDefinition = { name: "clock", deliveries: [{ kind: "single", provider: "stripe", event }] };
    await expect(runScenario(scenario, config, { clock: "now" as unknown as () => Date })).rejects.toMatchObject({ code: "INVALID_CLOCK" });
    await expect(runScenario(scenario, config, { clock: () => { throw new Error("clock-secret"); } })).rejects.toMatchObject({ code: "INVALID_CLOCK" });
    expect(requests).toBe(0);
  });

  it("produces identical timestamped Stripe signatures for repeated runs with a fixed clock", async () => {
    const headers: string[] = [];
    const baseUrl = await receiver((received) => { headers.push(String(received["stripe-signature"])); });
    const config = { target: { baseUrl }, providers: { stripe: stripe({ secret: "fixed-clock-secret" }) } };
    const scenario: ScenarioDefinition = { name: "fixed clock", deliveries: [{ kind: "single", provider: "stripe", event }] };
    const clock = () => new Date("2026-03-04T05:06:07.890Z");
    await runScenario(scenario, config, { clock });
    await runScenario(scenario, config, { clock });
    expect(headers).toHaveLength(2);
    expect(headers[0]).toBe(headers[1]);
    expect(headers[0]).toMatch(/^t=1772600767,v1=[0-9a-f]{64}$/);
  });
});
