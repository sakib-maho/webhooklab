import { createHash } from "node:crypto";
import { ScenarioSchema } from "./validation.js";
import { WebhookLabError, type DeliveryPlan, type PlannedDelivery, type ScenarioDefinition } from "./types.js";

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function cloneJson<T>(value: T): T {
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch {
    throw new WebhookLabError("INVALID_SCENARIO", "Event data must be JSON-serializable");
  }
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  }
  return value;
}

/** Calculate the non-negative wait for a planned offset at a supplied clock reading. */
export function scheduledDelayAt(groupStartedAt: number, scheduledOffsetMs: number, now: number): number {
  return Math.max(0, groupStartedAt + scheduledOffsetMs - now);
}

/** Validate a scenario and compile it into a stable, deeply frozen delivery plan. */
export function compileScenario(input: ScenarioDefinition, options: { readonly maxDeliveries?: number; readonly defaultTimeoutMs?: number; readonly seed?: string | number } = {}): DeliveryPlan {
  const parsed = ScenarioSchema.safeParse(input);
  if (!parsed.success) throw new WebhookLabError("INVALID_SCENARIO", "Scenario definition is invalid");
  const scenario = parsed.data;
  cloneJson(scenario.deliveries); // typed INVALID_SCENARIO for non-JSON event data before seed derivation
  const seedInput = options.seed ?? scenario.seed ?? stableJson(scenario);
  const seed = typeof seedInput === "string" ? seedInput : String(seedInput);
  const deliveries: PlannedDelivery[] = [];
  let groupIndex = 0;
  for (const item of scenario.deliveries) {
    if (item.kind === "sequence") {
      const sequenceStartIndex = deliveries.length;
      if (item.order.length !== item.events.length || new Set(item.order).size !== item.events.length || item.order.some((index) => index >= item.events.length)) {
        throw new WebhookLabError("INVALID_SCENARIO", "Sequence order must be a permutation of event indexes");
      }
      for (const index of item.order) {
        const event = item.events[index];
        if (event === undefined) throw new WebhookLabError("INVALID_SCENARIO", "Sequence references an unknown event");
        deliveries.push({ index: deliveries.length, groupIndex, attempt: 1, event, provider: item.provider, ...(item.path === undefined ? {} : { path: item.path }), scheduledOffsetMs: deliveries.length - sequenceStartIndex, concurrency: 1, timeoutMs: item.timeoutMs ?? options.defaultTimeoutMs ?? 5_000, ...(item.retry === undefined ? {} : { retry: item.retry }), ...(item.signature === undefined ? {} : { signature: item.signature }) });
      }
    } else {
      const count = item.kind === "duplicate" ? item.count : 1;
      for (let duplicateIndex = 0; duplicateIndex < count; duplicateIndex += 1) {
        const offset = item.kind === "duplicate" ? Math.floor(duplicateIndex / (item.concurrency ?? item.count)) : 0;
        deliveries.push({ index: deliveries.length, groupIndex, attempt: 1, event: item.event, provider: item.provider, ...(item.path === undefined ? {} : { path: item.path }), scheduledOffsetMs: offset, concurrency: item.kind === "duplicate" ? item.concurrency ?? item.count : 1, timeoutMs: item.timeoutMs ?? options.defaultTimeoutMs ?? 5_000, ...(item.retry === undefined ? {} : { retry: item.retry }), ...(item.signature === undefined ? {} : { signature: item.signature }) });
      }
    }
    groupIndex += 1;
  }
  const limit = options.maxDeliveries ?? 10_000;
  if (deliveries.length > limit) throw new WebhookLabError("DELIVERY_LIMIT_EXCEEDED", "Scenario exceeds the configured delivery limit");
  const plan = { scenario: scenario.name, seed, deliveries: cloneJson(deliveries) };
  // Include a digest of stable canonical input in the seed when implicit; the plan itself remains deterministic.
  if (options.seed === undefined && scenario.seed === undefined && seed !== createHash("sha256").update(stableJson(scenario)).digest("hex")) {
    return deepFreeze({ ...plan, seed: createHash("sha256").update(stableJson(scenario)).digest("hex") });
  }
  return deepFreeze(plan);
}
