import { randomUUID } from "node:crypto";
import { compileScenario } from "./plan.js";
import { ConfigSchema } from "./validation.js";
import { WebhookLabError, type AssertionCheck, type AssertionDefinition, type DeliveryPlan, type InternalAttempt, type RunOptions, type RunResult, type SanitizedAttempt, type ScenarioDefinition, type StateAdapter, type WebhookLabConfig } from "./types.js";

const BLOCKED_HEADERS = new Set(["authorization", "cookie", "set-cookie", "stripe-signature", "x-hub-signature-256"]);

function isLoopback(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return host === "localhost" || host.endsWith(".localhost") || host === "::1" || /^127(?:\.\d{1,3}){3}$/.test(host);
}

function validateTarget(config: WebhookLabConfig): URL {
  const parsed = ConfigSchema.safeParse(config);
  if (!parsed.success) throw new WebhookLabError("INVALID_CONFIG", "Configuration is invalid");
  for (const [key, provider] of Object.entries(config.providers)) {
    if (provider.id !== key || typeof provider.encode !== "function" || typeof provider.sign !== "function") throw new WebhookLabError("INVALID_CONFIG", "Provider definitions are invalid");
  }
  for (const [key, adapter] of Object.entries(config.state ?? {})) {
    if (adapter.name !== key || typeof adapter.read !== "function") throw new WebhookLabError("INVALID_CONFIG", "State adapter definitions are invalid");
  }
  const url = new URL(config.target.baseUrl);
  if (url.username !== "" || url.password !== "") throw new WebhookLabError("INVALID_CONFIG", "Target URL must not contain credentials");
  if (config.target.followRedirects === true) throw new WebhookLabError("UNSAFE_REDIRECTS", "Redirect following is disabled in Phase 1");
  if (!isLoopback(url.hostname) && config.target.allowRemote !== true) throw new WebhookLabError("UNSAFE_TARGET", "Remote targets require allowRemote: true");
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new WebhookLabError("UNSAFE_TARGET", "Target must use HTTP or HTTPS");
  return url;
}

function safeValue(value: unknown): string {
  if (typeof value === "number" || typeof value === "boolean" || value === null) return String(value);
  if (typeof value === "string") return `[string length ${value.length}]`;
  return "[value]";
}

function createCheck(failures: string[]): AssertionCheck {
  return {
    equal<T>(actual: T, expected: T, message = "values differ"): void {
      if (!Object.is(actual, expected)) failures.push(`${message}: expected ${safeValue(expected)}, received ${safeValue(actual)}`);
    },
    deepEqual<T>(actual: T, expected: T, message = "values differ"): void {
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(message);
    },
    satisfy<T>(actual: T, predicate: (value: T) => boolean, message: string): void {
      if (!predicate(actual)) failures.push(message);
    },
  };
}

async function mapLimit<T, U>(items: readonly T[], limit: number, signal: AbortSignal, fn: (item: T, index: number) => Promise<U>): Promise<U[]> {
  const output = new Array<U>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length || signal.aborted) return;
      const item = items[index];
      if (item === undefined) return;
      output[index] = await fn(item, index);
    }
  });
  await Promise.all(workers);
  return output;
}

async function executePlan(plan: DeliveryPlan, config: WebhookLabConfig, rootUrl: URL, signal: AbortSignal): Promise<InternalAttempt[]> {
  const limit = config.maxDeliveries ?? 10_000;
  if (plan.deliveries.length > limit) throw new WebhookLabError("DELIVERY_LIMIT_EXCEEDED", "Scenario exceeds the configured delivery limit");
  const maxConcurrency = Math.min(config.maxConcurrency ?? 16, 1_000);
  const results: InternalAttempt[] = [];
  // Groups run in declaration order and settle before the next group starts; within a group the
  // planned concurrency bounds in-flight requests and dispatch is released in stable index order.
  for (let start = 0; start < plan.deliveries.length && !signal.aborted;) {
    const groupIndex = plan.deliveries[start]?.groupIndex;
    let end = start;
    while (end < plan.deliveries.length && plan.deliveries[end]?.groupIndex === groupIndex) end += 1;
    const group = plan.deliveries.slice(start, end);
    start = end;
    const groupConcurrency = Math.min(group[0]?.concurrency ?? 1, maxConcurrency);
    const nested = await mapLimit(group, groupConcurrency, signal, (delivery) => executeDelivery(delivery, config, rootUrl, signal));
    for (const attempts of nested) if (attempts !== undefined) results.push(...attempts);
  }
  return results;
}

async function executeDelivery(delivery: DeliveryPlan["deliveries"][number], config: WebhookLabConfig, rootUrl: URL, signal: AbortSignal): Promise<InternalAttempt[]> {
  if (delivery.scheduledOffsetMs > 0) await delay(delivery.scheduledOffsetMs, signal);
  if (signal.aborted) return [] as InternalAttempt[];
  const provider = config.providers[delivery.provider];
  if (provider === undefined) throw new WebhookLabError("UNKNOWN_PROVIDER", "Scenario references an unknown provider");
  const encoded = provider.encode(delivery.event);
  const signed = provider.sign(encoded, new Date(0), delivery.signature);
  const destination = new URL(delivery.path, rootUrl);
  if (destination.origin !== rootUrl.origin || destination.username !== "" || destination.password !== "") throw new WebhookLabError("UNSAFE_TARGET", "Delivery path cannot change target origin");
  const attempts: InternalAttempt[] = [];
  const policy = delivery.retry;
  const maxAttempts = policy?.maxAttempts ?? 1;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const started = performance.now();
    const controller = new AbortController();
    const abort = (): void => controller.abort();
    signal.addEventListener("abort", abort, { once: true });
    const timeout = setTimeout(() => controller.abort(new DOMException("Timed out", "TimeoutError")), delivery.timeoutMs);
    let outcome: SanitizedAttempt["outcome"] = "network_error";
    let status: number | undefined;
    let responseHeaders: Record<string, string> = {};
    try {
      const response = await fetch(destination, {
        method: "POST",
        headers: signed.headers,
        body: signed.body.slice().buffer as ArrayBuffer,
        // Never follow redirects: a 3xx is recorded as the response and is not retried.
        redirect: "manual",
        signal: controller.signal,
      });
      outcome = "response";
      status = response.status;
      responseHeaders = Object.fromEntries(response.headers.entries());
      await response.arrayBuffer();
    } catch {
      if (signal.aborted) outcome = "aborted";
      else if (controller.signal.aborted) outcome = "timeout";
      else outcome = "network_error";
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener("abort", abort);
    }
    const sensitive = new Set(provider.sensitiveHeaders?.map((name) => name.toLowerCase()));
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(signed.headers)) {
      const name = key.toLowerCase();
      headers[name] = BLOCKED_HEADERS.has(name) || sensitive.has(name) ? "[REDACTED]" : value;
    }
    attempts.push(Object.freeze({ deliveryIndex: delivery.index, eventId: delivery.event.id, attempt, outcome, ...(status === undefined ? {} : { status }), durationMs: Math.round(performance.now() - started), ambiguous: outcome === "timeout", headers: Object.freeze(headers), responseHeaders: Object.freeze(responseHeaders) }));
    const shouldRetry = policy !== undefined && attempt < maxAttempts && (outcome === "timeout" && policy.on.includes("timeout") || outcome === "network_error" && policy.on.includes("network_error") || status !== undefined && status >= 500 && policy.on.includes("status_5xx"));
    if (!shouldRetry || signal.aborted) break;
    const delay = policy.delaysMs[attempt - 1] ?? 0;
    if (delay > 0) await waitOrAbort(delay, signal);
  }
  return attempts;
}

function delay(milliseconds: number, signal: AbortSignal): Promise<void> {
  const offset = performance.now();
  return new Promise<void>((resolve) => {
    const finish = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, milliseconds);
    signal.addEventListener("abort", finish, { once: true });
  }).then(() => {
    if (!signal.aborted && performance.now() - offset < milliseconds) return delay(milliseconds - (performance.now() - offset), signal);
  });
}

const waitOrAbort = delay;

async function runAssertion(definition: AssertionDefinition<never>, state: Readonly<Record<string, StateAdapter<unknown>>> | undefined, context: { runId: string; scenarioName: string; signal: AbortSignal }, attempts: readonly InternalAttempt[]): Promise<{ name: string; status: "passed" | "failed"; message?: string }> {
  const failures: string[] = [];
  if (definition.kind === "response") {
    // Evaluate the final attempt of each delivery so retry recovery is judged by its outcome; no response is a failure.
    const finalAttempts = new Map<number, InternalAttempt>();
    for (const attempt of attempts) finalAttempts.set(attempt.deliveryIndex, attempt);
    const failed = finalAttempts.size === 0 || [...finalAttempts.values()].some((attempt) => attempt.status !== definition.expectedStatus);
    return { name: definition.name, status: failed ? "failed" : "passed", ...(failed ? { message: "response status did not match expected status" } : {}) };
  }
  if (definition.run === undefined || definition.adapter === undefined) return { name: definition.name, status: "failed", message: "State assertion requires adapter and callback" };
  const adapter = state?.[definition.adapter];
  if (adapter === undefined) return { name: definition.name, status: "failed", message: "State adapter is not configured" };
  const check = createCheck(failures);
  const deadline = performance.now() + (definition.timeoutMs ?? 0);
  do {
    failures.length = 0;
    try {
      const run = definition.run as (state: unknown, check: AssertionCheck) => void | Promise<void>;
      await boundBy(definition.timeoutMs === undefined ? undefined : Math.max(deadline - performance.now(), 1), context.signal, async () => {
        const snapshot = await adapter.read(context);
        await run(snapshot, check);
      });
    } catch {
      failures.push("state assertion could not read or evaluate application state");
    }
    if (failures.length === 0) return { name: definition.name, status: "passed" };
    if (definition.timeoutMs === undefined || performance.now() >= deadline) break;
    await delay(definition.intervalMs ?? 25, context.signal);
  } while (!context.signal.aborted);
  return { name: definition.name, status: "failed", message: failures.join("; ") };
}

/** Settle `work` or reject once the deadline passes or the signal aborts, always clearing the timer. */
async function boundBy(milliseconds: number | undefined, signal: AbortSignal, work: () => Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const limit = new Promise<never>((_resolve, reject) => {
    if (milliseconds !== undefined) timer = setTimeout(() => reject(new Error("deadline")), milliseconds);
    onAbort = () => reject(new Error("aborted"));
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    await Promise.race([work(), limit]);
  } finally {
    clearTimeout(timer);
    if (onAbort !== undefined) signal.removeEventListener("abort", onAbort);
  }
}

/** Execute one scenario against the configured HTTP target. */
export async function runScenario(scenario: ScenarioDefinition, config: WebhookLabConfig, options: RunOptions = {}): Promise<RunResult> {
  const started = performance.now();
  const target = validateTarget(config);
  const plan = compileScenario(scenario, { ...(options.seed === undefined ? {} : { seed: options.seed }), ...(config.maxDeliveries === undefined ? {} : { maxDeliveries: config.maxDeliveries }) });
  const runId = randomUUID();
  const controller = new AbortController();
  const externalAbort = (): void => controller.abort();
  if (options.signal?.aborted === true) controller.abort();
  else options.signal?.addEventListener("abort", externalAbort, { once: true });
  let attempts: InternalAttempt[] = [];
  const assertions: RunResult["assertions"][number][] = [];
  let primaryError: unknown;
  try {
    attempts = await executePlan(plan, config, target, controller.signal);
    const aborted = controller.signal.aborted;
    if (!aborted) {
      for (const assertion of scenario.assertions ?? []) {
        assertions.push(await runAssertion(assertion, config.state, { runId, scenarioName: scenario.name, signal: controller.signal }, attempts));
      }
    }
    const sanitized = attempts.map(({ responseHeaders: _responseHeaders, ...attempt }) => Object.freeze(attempt));
    return Object.freeze({ schemaVersion: 1, runId, scenario: plan.scenario, seed: plan.seed, status: aborted || assertions.some((item) => item.status === "failed") ? "failed" : "passed", attempts: Object.freeze(sanitized), assertions: Object.freeze(assertions), durationMs: Math.round(performance.now() - started) });
  } catch (error) {
    primaryError = error;
    throw error;
  } finally {
    controller.abort();
    options.signal?.removeEventListener("abort", externalAbort);
    const adapters = Object.values(config.state ?? {});
    const cleanupErrors: unknown[] = [];
    for (const adapter of adapters) {
      try { await adapter.dispose?.(); } catch { cleanupErrors.push(new WebhookLabError("CLEANUP_FAILED", "A state adapter failed to dispose")); }
    }
    if (primaryError === undefined && cleanupErrors.length > 0) throw cleanupErrors[0];
  }
}
