import { createHash } from "node:crypto";

/** Holds sensitive bytes and known encodings for output sanitization. */
export class SecretRegistry {
  readonly #needles = new Set<string>();

  /** Register raw secret material and its common deterministic text encodings. */
  register(secret: string | Uint8Array): void {
    const bytes = typeof secret === "string" ? Buffer.from(secret, "utf8") : Buffer.from(secret);
    const raw = bytes.toString("utf8");
    if (bytes.length === 0) return;
    const forms = new Set([raw, bytes.toString("hex"), bytes.toString("base64"), bytes.toString("base64url")]);
    for (const form of forms) {
      if (form.length === 0) continue;
      this.#needles.add(form);
      const urlEncoded = encodeURIComponent(form);
      this.#needles.add(urlEncoded);
      this.#needles.add(urlEncoded.replace(/%20/g, "+"));
    }
  }

  /** Register a derived digest/signature and its common encodings. */
  registerDerived(value: string | Uint8Array): void {
    this.register(value);
  }

  /** Replace every registered form in arbitrary text. */
  redact(text: string): string {
    let result = text;
    for (const needle of [...this.#needles].sort((a, b) => b.length - a.length)) {
      if (needle.length > 0) result = result.split(needle).join("[REDACTED]");
    }
    return result;
  }

  /** Produce a stable canary used by tests without exposing registered bytes. */
  fingerprint(): string {
    return createHash("sha256").update([...this.#needles].sort().join("\0")).digest("hex");
  }
}
