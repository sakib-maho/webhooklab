import { createHmac, timingSafeEqual } from "node:crypto";
import { SecretRegistry } from "../core/secrets.js";
import type { EncodedEvent, SignatureMutation, SignedRequest, WebhookEvent, WebhookProvider } from "../core/types.js";

export interface StripeProviderOptions {
  readonly secret: string | Uint8Array;
  readonly path?: string;
  readonly secretRegistry?: SecretRegistry;
}

export interface StripeVerifyOptions {
  readonly now?: Date;
  readonly toleranceSeconds?: number;
}

const encoder = new TextEncoder();

function withWrongSecret(secret: string | Uint8Array): string | Buffer {
  return typeof secret === "string" ? `${secret}-wrong` : Buffer.concat([Buffer.from(secret), Buffer.from("-wrong")]);
}

function signedHeader(body: Uint8Array, secret: string | Uint8Array, seconds: number): string {
  const digest = createHmac("sha256", secret).update(`${seconds}.`).update(body).digest("hex");
  return `t=${seconds},v1=${digest}`;
}

/** Create a Stripe-compatible snapshot-event signature provider over exact UTF-8 JSON bytes. */
export function stripe(options: StripeProviderOptions): WebhookProvider {
  const secret = typeof options.secret === "string" ? options.secret : options.secret.slice();
  const registry = options.secretRegistry ?? new SecretRegistry();
  registry.register(secret);
  return Object.freeze({
    id: "stripe",
    ...(options.path === undefined ? {} : { path: options.path }),
    sensitiveHeaders: Object.freeze(["stripe-signature"]),
    supportedSignatureMutations: Object.freeze(["wrong_secret", "changed_body", "missing_header", "malformed_header", "stale_timestamp"] as const),
    registerSecrets(target: SecretRegistry): void { target.register(secret); },
    encode(event: WebhookEvent): EncodedEvent {
      const body = encoder.encode(JSON.stringify(event));
      return Object.freeze({ eventId: event.id, eventType: event.type, body, contentType: "application/json" });
    },
    sign(event: EncodedEvent, deliveredAt: Date, mutation?: SignatureMutation): SignedRequest {
      let seconds = Math.floor(deliveredAt.getTime() / 1_000);
      if (mutation?.kind === "stale_timestamp") seconds -= Math.ceil(mutation.ageMs / 1_000);
      const header = signedHeader(event.body, mutation?.kind === "wrong_secret" ? withWrongSecret(secret) : secret, seconds);
      registry.registerDerived(header);
      registry.registerDerived(header.slice(header.indexOf(",v1=") + ",v1=".length));
      let body = event.body.slice();
      const headers: Record<string, string> = { "content-type": event.contentType, "stripe-signature": header };
      if (mutation?.kind === "changed_body" && body.length > 0) body[0] = (body[0] ?? 0) ^ 1;
      if (mutation?.kind === "missing_header") delete headers["stripe-signature"];
      if (mutation?.kind === "malformed_header") headers["stripe-signature"] = "not-a-signature";
      return Object.freeze({ body, headers: Object.freeze(headers) });
    },
  });
}

/** Verify Stripe's t/v1 signature list over exact request bytes; malformed inputs return false. */
export function verifyStripeSignature(rawBody: Uint8Array, header: string | null | undefined, secret: string | Uint8Array, options: StripeVerifyOptions = {}): boolean {
  if (header === null || header === undefined) return false;
  const tolerance = options.toleranceSeconds ?? 300;
  const now = options.now ?? new Date();
  if (!Number.isFinite(tolerance) || tolerance < 0 || !Number.isFinite(now.getTime())) return false;
  let timestamp: number | undefined;
  const signatures: string[] = [];
  for (const part of header.split(",")) {
    const separator = part.indexOf("=");
    if (separator < 1) continue;
    const key = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (key === "t" && timestamp === undefined && /^\d+$/.test(value)) timestamp = Number(value);
    // Stripe emits lowercase hex and receivers compare the exact string, so uppercase is not accepted.
    if (key === "v1" && /^[a-f0-9]{64}$/.test(value)) signatures.push(value);
  }
  if (timestamp === undefined || !Number.isSafeInteger(timestamp) || signatures.length === 0) return false;
  if (tolerance !== 0 && Math.floor(now.getTime() / 1_000) - timestamp > tolerance) return false;
  const expected = Buffer.from(signedHeader(rawBody, secret, timestamp).slice("t=".length + String(timestamp).length + 4), "hex");
  return signatures.some((candidate) => {
    const supplied = Buffer.from(candidate, "hex");
    return supplied.length === expected.length && timingSafeEqual(supplied, expected);
  });
}
