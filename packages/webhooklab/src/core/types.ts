import type { z } from "zod";
import type { EventSchema, ScenarioSchema } from "./validation.js";

export type WebhookEvent = z.infer<typeof EventSchema>;
export type ScenarioInput = z.infer<typeof ScenarioSchema>;

export interface EncodedEvent {
  readonly eventId: string;
  readonly eventType: string;
  readonly body: Uint8Array;
  readonly contentType: string;
}

export interface SignedRequest {
  readonly body: Uint8Array;
  readonly headers: Readonly<Record<string, string>>;
}

export interface WebhookProvider {
  readonly id: string;
  /** Default request path used when a delivery does not specify one. */
  readonly path?: string;
  /** Header names whose values are credentials or signatures and must be redacted in reports. */
  readonly sensitiveHeaders?: readonly string[];
  /** Signature mutations this provider can model; unsupported mutations fail preflight. */
  readonly supportedSignatureMutations?: readonly SignatureMutation["kind"][];
  /** Register provider-owned signing material in the run's central redaction registry. */
  registerSecrets?(registry: import("./secrets.js").SecretRegistry): void;
  encode(event: WebhookEvent): EncodedEvent;
  sign(event: EncodedEvent, deliveredAt: Date, mutation?: SignatureMutation): SignedRequest;
}

export type SignatureMutation =
  | { readonly kind: "wrong_secret" }
  | { readonly kind: "changed_body" }
  | { readonly kind: "missing_header" }
  | { readonly kind: "malformed_header" }
  | { readonly kind: "stale_timestamp"; readonly ageMs: number };

export interface AssertionCheck {
  equal<T>(actual: T, expected: T, message?: string): void;
  deepEqual<T>(actual: T, expected: T, message?: string): void;
  match(actual: string, expected: RegExp, message?: string): void;
  satisfy<T>(actual: T, predicate: (value: T) => boolean, message: string): void;
}

export interface StateReadContext {
  readonly runId: string;
  readonly scenarioName: string;
  readonly signal: AbortSignal;
}

export interface StateAdapter<TState> {
  readonly name: string;
  read(context: StateReadContext): Promise<TState>;
  dispose?(): Promise<void>;
}

export interface WebhookLabConfigInput {
  readonly target: WebhookLabConfig["target"];
  readonly providers: Readonly<Record<string, unknown>>;
  readonly state?: Readonly<Record<string, unknown>>;
  readonly maxDeliveries?: number;
  readonly maxConcurrency?: number;
  readonly secretRegistry?: import("./secrets.js").SecretRegistry;
}

export type AssertionCallback<TState> = (state: TState, check: AssertionCheck) => void | Promise<void>;

export interface StateAssertionDefinition<TState = unknown> {
  readonly kind: "state";
  readonly name: string;
  readonly adapter: string;
  readonly run: AssertionCallback<TState>;
  readonly timeoutMs?: number;
  readonly intervalMs?: number;
  readonly eventually?: { readonly timeoutMs: number; readonly intervalMs: number };
}

export interface ResponseAssertionDefinition {
  readonly kind: "response";
  readonly name: string;
  readonly expectedStatus: number;
}

export type AssertionDefinition<TState = unknown> = StateAssertionDefinition<TState> | ResponseAssertionDefinition;

export interface RetryPolicy {
  readonly maxAttempts: number;
  readonly delaysMs: readonly number[];
  readonly on: readonly ("timeout" | "network_error" | "status_5xx")[];
}

export type DeliveryInput =
  | { readonly kind: "single"; readonly provider: string; readonly event: WebhookEvent; readonly path?: string; readonly timeoutMs?: number; readonly retry?: RetryPolicy; readonly signature?: SignatureMutation }
  | { readonly kind: "duplicate"; readonly provider: string; readonly event: WebhookEvent; readonly count: number; readonly concurrency?: number; readonly path?: string; readonly timeoutMs?: number; readonly retry?: RetryPolicy; readonly signature?: SignatureMutation }
  | { readonly kind: "sequence"; readonly provider: string; readonly events: readonly WebhookEvent[]; readonly order: readonly number[]; readonly path?: string; readonly timeoutMs?: number; readonly retry?: RetryPolicy; readonly signature?: SignatureMutation };

export interface ScenarioDefinition {
  readonly name: string;
  readonly seed?: string | number;
  readonly deliveries: readonly DeliveryInput[];
  readonly assertions?: readonly AssertionDefinition<never>[];
}

export interface PlannedDelivery {
  readonly index: number;
  readonly groupIndex: number;
  readonly attempt: number;
  readonly event: WebhookEvent;
  readonly provider: string;
  readonly path?: string;
  readonly scheduledOffsetMs: number;
  /** Maximum in-flight requests for this delivery group; groups run in index order and settle before the next starts. */
  readonly concurrency: number;
  readonly timeoutMs: number;
  readonly retry?: RetryPolicy;
  readonly signature?: SignatureMutation;
}

export interface DeliveryPlan {
  readonly scenario: string;
  readonly seed: string;
  readonly deliveries: readonly PlannedDelivery[];
}

export interface WebhookLabConfig {
  readonly target: {
    readonly baseUrl: string;
    readonly allowRemote?: boolean;
    readonly followRedirects?: boolean;
    readonly defaultTimeoutMs?: number;
  };
  readonly providers: Readonly<Record<string, WebhookProvider>>;
  readonly state?: Readonly<Record<string, StateAdapter<unknown>>>;
  readonly maxDeliveries?: number;
  readonly maxConcurrency?: number;
  readonly secretRegistry?: import("./secrets.js").SecretRegistry;
}

export interface SanitizedAttempt {
  readonly deliveryIndex: number;
  readonly eventId: string;
  readonly attempt: number;
  readonly outcome: "response" | "timeout" | "network_error" | "aborted";
  readonly status?: number;
  readonly durationMs: number;
  readonly ambiguous: boolean;
  readonly headers: Readonly<Record<string, string>>;
}

export interface AssertionResult {
  readonly name: string;
  readonly status: "passed" | "failed";
  readonly message?: string;
}

export interface RunResult {
  readonly schemaVersion: 1;
  readonly runId: string;
  readonly scenario: string;
  readonly seed: string;
  readonly status: "passed" | "failed";
  readonly attempts: readonly SanitizedAttempt[];
  readonly assertions: readonly AssertionResult[];
  readonly startedAt: string;
  readonly durationMs: number;
}

/** A configuration or runtime failure. Assertion mismatches remain in a failed RunResult. */
export class WebhookLabExecutionError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "WebhookLabExecutionError";
  }
}

export interface InternalAttempt extends SanitizedAttempt {
  readonly responseHeaders: Readonly<Record<string, string>>;
}

export interface RunOptions {
  readonly seed?: string | number;
  readonly signal?: AbortSignal;
  readonly clock?: () => Date;
}

export interface LoadProjectOptions {
  /** Explicit CLI opt-in applied before target validation. */
  readonly allowRemote?: boolean;
  /** Unique cache key for fresh config/scenario module instances across runs. */
  readonly cacheKey?: string;
}

export class WebhookLabError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "WebhookLabError";
  }
}

export type { z };
export type { ScenarioSchema };
