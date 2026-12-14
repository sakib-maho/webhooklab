import { createHmac } from "node:crypto";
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
}

/** Create an unsigned or HMAC-SHA256/SHA512 webhook provider for local tests. */
export function customProvider(options: CustomProviderOptions): WebhookProvider {
  const path = options.path ?? "/";
  const baseHeaders = Object.freeze({ "content-type": "application/json", ...(options.headers ?? {}) });
  return Object.freeze({
    id: options.id,
    path,
    sensitiveHeaders: Object.freeze(options.hmac === undefined ? [] : [options.hmac.header.toLowerCase()]),
    encode(event: WebhookEvent): EncodedEvent {
      const body = new TextEncoder().encode(JSON.stringify(event));
      return Object.freeze({ eventId: event.id, eventType: event.type, body, contentType: "application/json" });
    },
    sign(event: EncodedEvent, deliveredAt: Date, mutation?: SignatureMutation): SignedRequest {
      const headers: Record<string, string> = { ...baseHeaders };
      if (headers["x-event-id"] === undefined) headers["x-event-id"] = event.eventId;
      const body = event.body.slice();
      if (options.hmac !== undefined) {
        const secret = mutation?.kind === "wrong_secret" ? `${options.hmac.secret.toString()}-wrong` : options.hmac.secret;
        const input = options.hmac.signingInput?.(body, { id: event.eventId, type: event.eventType, data: null }, deliveredAt) ?? body;
        const digest = createHmac(options.hmac.algorithm ?? "sha256", secret).update(input).digest(options.hmac.encoding ?? "hex");
        // Mutations apply after valid signing: the header stays valid for the original bytes only.
        if (mutation?.kind === "changed_body" && body.length > 0) body[0] = (body[0] ?? 0) ^ 1;
        if (mutation?.kind !== "missing_header") headers[options.hmac.header.toLowerCase()] = mutation?.kind === "malformed_header" ? "not-a-signature" : `${options.hmac.prefix ?? ""}${digest}`;
      }
      return Object.freeze({ body, headers: Object.freeze(headers) });
    },
  });
}
