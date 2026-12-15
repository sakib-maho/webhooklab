import { createHmac } from "node:crypto";
import { SecretRegistry } from "../core/secrets.js";
import type { EncodedEvent, SignatureMutation, SignedRequest, WebhookEvent, WebhookProvider } from "../core/types.js";

export interface CustomHmacOptions {
  readonly secret: Uint8Array | string;
  readonly header: string;
  readonly algorithm?: "sha256" | "sha512";
  readonly encoding?: "hex" | "base64";
  readonly prefix?: string;
  readonly signingInput?: (body: Uint8Array, event: WebhookEvent, deliveredAt: Date) => Uint8Array;
}

export interface CustomProviderOptions {
  readonly id: string;
  readonly path?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly hmac?: CustomHmacOptions;
  readonly secretRegistry?: SecretRegistry;
}

/** Create an unsigned or HMAC-SHA256/SHA512 webhook provider for local tests. */
export function customProvider(options: CustomProviderOptions): WebhookProvider {
  const hmac = options.hmac === undefined ? undefined : { ...options.hmac, secret: typeof options.hmac.secret === "string" ? options.hmac.secret : options.hmac.secret.slice() };
  const registry = options.secretRegistry ?? new SecretRegistry();
  if (hmac !== undefined) registry.register(hmac.secret);
  const path = options.path ?? "/";
  const baseHeaders = Object.freeze({ "content-type": "application/json", ...(options.headers ?? {}) });
  return Object.freeze({
    id: options.id,
    path,
    sensitiveHeaders: Object.freeze(hmac === undefined ? [] : [hmac.header.toLowerCase()]),
    supportedSignatureMutations: Object.freeze(hmac === undefined ? [] : ["wrong_secret", "changed_body", "missing_header", "malformed_header"] as const),
    ...(hmac === undefined ? {} : { registerSecrets(target: SecretRegistry): void { target.register(hmac.secret); } }),
    encode(event: WebhookEvent): EncodedEvent {
      const body = new TextEncoder().encode(JSON.stringify(event));
      return Object.freeze({ eventId: event.id, eventType: event.type, body, contentType: "application/json" });
    },
    sign(event: EncodedEvent, deliveredAt: Date, mutation?: SignatureMutation): SignedRequest {
      const headers: Record<string, string> = { ...baseHeaders };
      if (headers["x-event-id"] === undefined) headers["x-event-id"] = event.eventId;
      const body = event.body.slice();
      if (hmac !== undefined) {
        const secret = mutation?.kind === "wrong_secret"
          ? Buffer.concat([typeof hmac.secret === "string" ? Buffer.from(hmac.secret) : Buffer.from(hmac.secret), Buffer.from("-wrong")])
          : hmac.secret;
        const originalEvent = JSON.parse(new TextDecoder().decode(body)) as WebhookEvent;
        const input = hmac.signingInput?.(body, originalEvent, deliveredAt) ?? body;
        const digest = createHmac(hmac.algorithm ?? "sha256", secret).update(input).digest(hmac.encoding ?? "hex");
        registry.registerDerived(digest);
        registry.registerDerived(`${hmac.prefix ?? ""}${digest}`);
        // Mutations apply after valid signing: the header stays valid for the original bytes only.
        if (mutation?.kind === "changed_body" && body.length > 0) body[0] = (body[0] ?? 0) ^ 1;
        if (mutation?.kind !== "missing_header") headers[hmac.header.toLowerCase()] = mutation?.kind === "malformed_header" ? "not-a-signature" : `${hmac.prefix ?? ""}${digest}`;
      }
      return Object.freeze({ body, headers: Object.freeze(headers) });
    },
  });
}
