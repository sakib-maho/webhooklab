import { createHmac, timingSafeEqual } from "node:crypto";
import { SecretRegistry } from "../core/secrets.js";
import type { EncodedEvent, SignatureMutation, SignedRequest, WebhookEvent, WebhookProvider } from "../core/types.js";

export interface GitHubProviderOptions {
  readonly secret: string | Uint8Array;
  readonly eventName: string;
  readonly path?: string;
  readonly secretRegistry?: SecretRegistry;
}

const encoder = new TextEncoder();

function withWrongSecret(secret: string | Uint8Array): string | Buffer {
  return typeof secret === "string" ? `${secret}-wrong` : Buffer.concat([Buffer.from(secret), Buffer.from("-wrong")]);
}

function digest(body: Uint8Array, secret: string | Uint8Array): string {
  return createHmac("sha256", secret).update(body).digest("hex");
}

/** Create a GitHub-compatible webhook signature provider with stable delivery identity. */
export function github(options: GitHubProviderOptions): WebhookProvider {
  const secret = typeof options.secret === "string" ? options.secret : options.secret.slice();
  const registry = options.secretRegistry ?? new SecretRegistry();
  registry.register(secret);
  return Object.freeze({
    id: "github",
    ...(options.path === undefined ? {} : { path: options.path }),
    sensitiveHeaders: Object.freeze(["x-hub-signature-256"]),
    supportedSignatureMutations: Object.freeze(["wrong_secret", "changed_body", "missing_header", "malformed_header"] as const),
    registerSecrets(target: SecretRegistry): void { target.register(secret); },
    encode(event: WebhookEvent): EncodedEvent {
      const body = encoder.encode(JSON.stringify(event));
      return Object.freeze({ eventId: event.id, eventType: event.type, body, contentType: "application/json" });
    },
    sign(event: EncodedEvent, _deliveredAt: Date, mutation?: SignatureMutation): SignedRequest {
      const signingSecret = mutation?.kind === "wrong_secret" ? withWrongSecret(secret) : secret;
      const signature = `sha256=${digest(event.body, signingSecret)}`;
      registry.registerDerived(signature);
      registry.registerDerived(signature.slice("sha256=".length));
      const body = event.body.slice();
      if (mutation?.kind === "changed_body" && body.length > 0) body[0] = (body[0] ?? 0) ^ 1;
      const headers: Record<string, string> = {
        "content-type": event.contentType,
        "x-github-event": options.eventName,
        "x-github-delivery": event.eventId,
        "x-hub-signature-256": signature,
      };
      if (mutation?.kind === "missing_header") delete headers["x-hub-signature-256"];
      if (mutation?.kind === "malformed_header") headers["x-hub-signature-256"] = "not-a-signature";
      return Object.freeze({ body, headers: Object.freeze(headers) });
    },
  });
}

/** Verify GitHub's sha256 signature over exact request bytes; malformed inputs return false. */
export function verifyGitHubSignature(rawBody: Uint8Array, signatureHeader: string | null | undefined, secret: string | Uint8Array): boolean {
  if (signatureHeader === null || signatureHeader === undefined) return false;
  const match = /^sha256=([a-f0-9]{64})$/.exec(signatureHeader);
  if (match?.[1] === undefined) return false;
  const expected = Buffer.from(digest(rawBody, secret), "hex");
  const supplied = Buffer.from(match[1], "hex");
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}
