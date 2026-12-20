import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { compileScenario, scheduledDelayAt } from "./plan.js";
import { validateConfig } from "./config.js";
import { WebhookLabError, WebhookLabExecutionError, type AssertionCheck, type AssertionDefinition, type DeliveryPlan, type InternalAttempt, type RunOptions, type RunResult, type SanitizedAttempt, type ScenarioDefinition, type StateAdapter, type WebhookLabConfig } from "./types.js";

const BLOCKED_HEADERS = new Set(["authorization", "cookie", "set-cookie", "stripe-signature", "x-hub-signature-256"]);

function validateTarget(config: WebhookLabConfig): URL {
  validateConfig(config);
  return new URL(config.target.baseUrl);
}

function resolveDestination(path: string | undefined, rootUrl: URL): URL {
  let destination: URL;
  try { destination = new URL(path ?? "/", rootUrl); }
  catch { throw new WebhookLabError("UNSAFE_TARGET", "Delivery path must be a valid URL path"); }
  if (destination.origin !== rootUrl.origin || destination.username !== "" || destination.password !== "") {
    throw new WebhookLabError("UNSAFE_TARGET", "Delivery path cannot change target origin");
  }
  return destination;
}

function safeValue(value: unknown): string {
  if (typeof value === "number" || typeof value === "boolean" || value === null) return String(value);
  if (typeof value === "string") return `[string length ${value.length}]`;
  return "[value]";
}

function safeExecutionMessage(error: unknown, registry: WebhookLabConfig["secretRegistry"]): string {
  if (!(error instanceof Error)) return "Execution failed";
  return registry?.redact(error.message) ?? error.message;
}

function createCheck(failures: string[]): AssertionCheck {
  return {
    equal<T>(actual: T, expected: T, message = "values differ"): void {
      if (!Object.is(actual, expected)) failures.push(`${message}: expected ${safeValue(expected)}, received ${safeValue(actual)}`);
    },
    deepEqual<T>(actual: T, expected: T, message = "values differ"): void {
      if (!isDeepStrictEqual(actual, expected)) failures.push(message);
    },
    match(actual: string, expected: RegExp, message = "string did not match"): void {
      expected.lastIndex = 0;
      if (!expected.test(actual)) failures.push(message);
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

async function executePlan(plan: DeliveryPlan, config: WebhookLabConfig, rootUrl: URL, signal: AbortSignal, clock: () => Date): Promise<InternalAttempt[]> {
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
    const groupStartedAt = performance.now();
    const nested = await mapLimit(group, groupConcurrency, signal, (delivery) => executeDelivery(delivery, config, rootUrl, signal, clock, groupStartedAt));
    for (const attempts of nested) if (attempts !== undefined) results.push(...attempts);
  }
  return results;
}

async function executeDelivery(delivery: DeliveryPlan["deliveries"][number], config: WebhookLabConfig, rootUrl: URL, signal: AbortSignal, clock: () => Date, groupStartedAt: number): Promise<InternalAttempt[]> {
  const remainingOffsetMs = scheduledDelayAt(groupStartedAt, delivery.scheduledOffsetMs, performance.now());
  if (remainingOffsetMs > 0) await delay(remainingOffsetMs, signal);
  if (signal.aborted) return [] as InternalAttempt[];
  const provider = config.providers[delivery.provider];
  if (provider === undefined) throw new WebhookLabError("UNKNOWN_PROVIDER", "Scenario references an unknown provider");
  const encoded = provider.encode(delivery.event);
  const destination = resolveDestination(delivery.path ?? provider.path, rootUrl);
  const attempts: InternalAttempt[] = [];
  const policy = delivery.retry;
  const maxAttempts = policy?.maxAttempts ?? 1;
  const secretRegistry = config.secretRegistry;
  const sensitiveHeaderNames = new Set(provider.sensitiveHeaders?.map((name) => name.toLowerCase()));
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (signal.aborted) break;
    const clockValue = clock();
    if (!(clockValue instanceof Date) || !Number.isFinite(clockValue.getTime())) throw new WebhookLabExecutionError("INVALID_CLOCK", "Run clock returned an invalid date");
    const signedAt = new Date(clockValue.getTime());
    const signed = provider.sign(encoded, signedAt, delivery.signature);
    for (const [name, value] of Object.entries(signed.headers)) {
      if (sensitiveHeaderNames.has(name.toLowerCase())) secretRegistry?.registerDerived(value);
    }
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
      responseHeaders = Object.fromEntries([...response.headers.entries()].map(([name, value]) => [name, secretRegistry?.redact(value) ?? value]));
      await response.body?.cancel();
    } catch {
      if (signal.aborted) outcome = "aborted";
      else if (controller.signal.aborted) outcome = "timeout";
      else outcome = "network_error";
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener("abort", abort);
    }
    const sensitive = sensitiveHeaderNames;
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(signed.headers)) {
      const name = key.toLowerCase();
      headers[name] = BLOCKED_HEADERS.has(name) || sensitive.has(name) ? "[REDACTED]" : value;
    }
    const sanitizedHeaders = Object.fromEntries(Object.entries(headers).map(([name, value]) => [name, secretRegistry?.redact(value) ?? value]));
    attempts.push(Object.freeze({ deliveryIndex: delivery.index, eventId: delivery.event.id, attempt, outcome, ...(status === undefined ? {} : { status }), durationMs: Math.round(performance.now() - started), ambiguous: outcome === "timeout", headers: Object.freeze(sanitizedHeaders), responseHeaders: Object.freeze(responseHeaders) }));
    const shouldRetry = policy !== undefined && attempt < maxAttempts && (outcome === "timeout" && policy.on.includes("timeout") || outcome === "network_error" && policy.on.includes("network_error") || status !== undefined && status >= 500 && policy.on.includes("status_5xx"));
    if (!shouldRetry || signal.aborted) break;
    const delay = policy.delaysMs[attempt - 1] ?? 0;
    if (delay > 0) await waitOrAbort(delay, signal);
    if (signal.aborted) break;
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
    if (signal.aborted) finish();
  }).then(() => {
    if (!signal.aborted && performance.now() - offset < milliseconds) return delay(milliseconds - (performance.now() - offset), signal);
  });
}

const waitOrAbort = delay;

async function runAssertion(definition: AssertionDefinition<never>, state: Readonly<Record<string, StateAdapter<unknown>>> | undefined, context: { runId: string; scenarioName: string; signal: AbortSignal }, attempts: readonly InternalAttempt[], secrets: WebhookLabConfig["secretRegistry"]): Promise<{ name: string; status: "passed" | "failed"; message?: string }> {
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
  const eventually = definition.eventually ?? (definition.timeoutMs === undefined ? undefined : { timeoutMs: definition.timeoutMs, intervalMs: definition.intervalMs ?? 25 });
  const deadline = performance.now() + (eventually?.timeoutMs ?? 0);
  do {
    failures.length = 0;
    try {
      const run = definition.run as (state: unknown, check: AssertionCheck) => void | Promise<void>;
      const assertionController = new AbortController();
      const assertionSignal = AbortSignal.any([context.signal, assertionController.signal]);
      await boundBy(eventually === undefined ? undefined : Math.max(deadline - performance.now(), 1), assertionSignal, async () => {
        const snapshot = await adapter.read({ ...context, signal: assertionSignal });
        await run(snapshot, check);
      }, () => assertionController.abort(new DOMException("Assertion deadline exceeded", "TimeoutError")));
    } catch (error) {
      if (error instanceof Error && error.message === "deadline") {
        failures.push("state assertion deadline exceeded");
      } else if (error instanceof Error && error.message === "aborted") {
        failures.push("state assertion was aborted");
      } else {
        throw new WebhookLabExecutionError("ASSERTION_EXECUTION_FAILED", "State assertion execution failed");
      }
    }
    if (failures.length === 0) return { name: definition.name, status: "passed" };
    if (eventually === undefined || performance.now() >= deadline) break;
    await delay(eventually.intervalMs, context.signal);
  } while (!context.signal.aborted);
  return { name: definition.name, status: "failed", message: secrets?.redact(failures.join("; ")) ?? failures.join("; ") };
}

/** Settle `work` or reject once the deadline passes or the signal aborts, always clearing the timer. */
async function boundBy(milliseconds: number | undefined, signal: AbortSignal, work: () => Promise<void>, onDeadline: () => void): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const limit = new Promise<never>((_resolve, reject) => {
    if (milliseconds !== undefined) timer = setTimeout(() => { onDeadline(); reject(new Error("deadline")); }, milliseconds);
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

/** Reject unknown providers, origin-changing paths, and unknown state adapters before any request is sent. */
function preflight(plan: DeliveryPlan, scenario: ScenarioDefinition, config: WebhookLabConfig, rootUrl: URL): void {
  for (const delivery of plan.deliveries) {
    const provider = config.providers[delivery.provider];
    if (provider === undefined) throw new WebhookLabError("INVALID_SCENARIO", "Scenario references an unknown provider");
    resolveDestination(delivery.path ?? provider.path, rootUrl);
    // Providers that do not declare supported mutations (Phase 1 contract) keep handling mutations themselves.
    if (delivery.signature !== undefined && provider.supportedSignatureMutations !== undefined && !provider.supportedSignatureMutations.includes(delivery.signature.kind)) throw new WebhookLabError("UNSUPPORTED_SIGNATURE_MUTATION", "Selected provider does not support this signature mutation");
  }
  for (const assertion of scenario.assertions ?? []) {
    if (assertion.kind === "state" && config.state?.[assertion.adapter] === undefined) throw new WebhookLabError("INVALID_SCENARIO", "Scenario references an unknown state adapter");
  }
}

/** Execute one scenario against the configured HTTP target. */
export async function runScenario(scenario: ScenarioDefinition, config: WebhookLabConfig, options: RunOptions = {}): Promise<RunResult> {
  const sourceClock = options.clock ?? (() => new Date());
  if (typeof sourceClock !== "function") throw new WebhookLabExecutionError("INVALID_CLOCK", "Run clock must be a function");
  const clock = (): Date => {
    let value: unknown;
    try { value = sourceClock(); } catch { throw new WebhookLabExecutionError("INVALID_CLOCK", "Run clock failed"); }
    if (!(value instanceof Date) || !Number.isFinite(value.getTime())) throw new WebhookLabExecutionError("INVALID_CLOCK", "Run clock returned an invalid date");
    return value;
  };
  const initialClock = clock();
  const startedAt = initialClock.toISOString();
  const started = performance.now();
  const target = validateTarget(config);
  const plan = compileScenario(scenario, { ...(options.seed === undefined ? {} : { seed: options.seed }), ...(config.maxDeliveries === undefined ? {} : { maxDeliveries: config.maxDeliveries }), ...(config.target.defaultTimeoutMs === undefined ? {} : { defaultTimeoutMs: config.target.defaultTimeoutMs }) });
  preflight(plan, scenario, config, target);
  const runId = randomUUID();
  const controller = new AbortController();
  const externalAbort = (): void => controller.abort();
  if (options.signal?.aborted === true) controller.abort();
  else options.signal?.addEventListener("abort", externalAbort, { once: true });
  let attempts: InternalAttempt[] = [];
  const assertions: RunResult["assertions"][number][] = [];
  let primaryError: unknown;
  try {
    attempts = await executePlan(plan, config, target, controller.signal, clock);
    const aborted = controller.signal.aborted;
    if (!aborted) {
      for (const assertion of scenario.assertions ?? []) {
        assertions.push(await runAssertion(assertion, config.state, { runId, scenarioName: scenario.name, signal: controller.signal }, attempts, config.secretRegistry));
      }
    }
    const sanitized = attempts.map(({ responseHeaders: _responseHeaders, ...attempt }) => {
      const headers = Object.fromEntries(Object.entries(attempt.headers).map(([name, value]) => [name, config.secretRegistry?.redact(value) ?? value]));
      return Object.freeze({ ...attempt, eventId: config.secretRegistry?.redact(attempt.eventId) ?? attempt.eventId, headers: Object.freeze(headers) });
    });
    const sanitizedAssertions = assertions.map((item) => Object.freeze({ ...item, name: config.secretRegistry?.redact(item.name) ?? item.name, ...(item.message === undefined ? {} : { message: config.secretRegistry?.redact(item.message) ?? item.message }) }));
    return Object.freeze({ schemaVersion: 1, runId, scenario: config.secretRegistry?.redact(plan.scenario) ?? plan.scenario, seed: config.secretRegistry?.redact(plan.seed) ?? plan.seed, status: aborted || assertions.some((item) => item.status === "failed") ? "failed" : "passed", attempts: Object.freeze(sanitized), assertions: Object.freeze(sanitizedAssertions), startedAt, durationMs: Math.round(performance.now() - started) });
  } catch (error) {
    primaryError = error;
    if (error instanceof WebhookLabExecutionError) throw new WebhookLabExecutionError(error.code, safeExecutionMessage(error, config.secretRegistry));
    if (error instanceof WebhookLabError) throw new WebhookLabExecutionError(error.code, safeExecutionMessage(error, config.secretRegistry));
    throw new WebhookLabExecutionError("EXECUTION_FAILED", "Webhook execution failed");
  } finally {
    controller.abort();
    options.signal?.removeEventListener("abort", externalAbort);
    const adapters = Object.values(config.state ?? {});
    let cleanupFailed = false;
    for (const adapter of new Set(adapters)) {
      try { await adapter.dispose?.(); } catch { cleanupFailed = true; }
    }
    if (cleanupFailed) {
      const message = primaryError === undefined ? "A state adapter failed to dispose" : "Execution and state adapter cleanup both failed";
      throw new WebhookLabExecutionError("CLEANUP_FAILED", message);
    }
  }
}
