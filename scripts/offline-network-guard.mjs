import { appendFileSync } from "node:fs";

const loopback = (hostname) => {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return host === "localhost" || host.endsWith(".localhost") || host === "::1" || /^127(?:\.\d{1,3}){3}$/.test(host);
};
const nativeFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const requestUrl = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
  if (!loopback(requestUrl.hostname)) {
    const markerPath = process.env.WEBHOOKLAB_OFFLINE_GUARD_MARKER;
    if (markerPath !== undefined) appendFileSync(markerPath, `${requestUrl.protocol}//${requestUrl.hostname}\n`, { mode: 0o600 });
    throw new Error("Offline test guard blocked a non-loopback Fetch request");
  }
  return nativeFetch(input, init);
};
