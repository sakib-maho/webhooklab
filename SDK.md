# Public SDK Specification

Status: pre-implementation contract for `webhooklab` 0.x

## Import surface

```ts
import {
  defineConfig,
  defineScenario,
  expectState,
  github,
  runScenario,
  stripe,
  customProvider,
  type StateAdapter,
  type RunResult,
  type WebhookLabConfig,
} from "webhooklab";
```

No class construction is required for common use. Builders return immutable definitions and do not perform I/O. `runScenario` is the explicit I/O boundary.

## Configuration

```ts
export interface WebhookLabConfig {
  target: {
    baseUrl: string;
    allowRemote?: boolean;       // default false
    followRedirects?: boolean;   // default false
    defaultTimeoutMs?: number;   // default 5_000
  };
  providers: Record<string, WebhookProvider<unknown>>;
  state?: Record<string, StateAdapter<unknown>>;
  reporting?: {
    includeBodies?: boolean;     // default false
    sensitiveHeaders?: string[];
    redactJsonPointers?: string[];
    maxBodyBytes?: number;
  };
}

export declare function defineConfig(
  config: WebhookLabConfig,
): WebhookLabConfig;
```

Implementation schemas reject unknown keys. A provider secret is referenced by environment variable name:

```ts
stripe({ secret: { env: "STRIPE_WEBHOOK_SECRET" } });
```

Literal secret CLI arguments are forbidden. The SDK may accept an in-memory `Uint8Array` for programmatic tests, but its value is registered for redaction immediately and is never included in a definition's inspectable representation.

## Provider contract

```ts
export interface WebhookProvider<TEvent> {
  readonly id: string;
  encode(event: TEvent): EncodedEvent;
  sign(input: SignInput): SignedRequest;
}

export interface EncodedEvent {
  readonly eventId: string;
  readonly eventType: string;
  readonly body: Uint8Array;
  readonly contentType: string;
}

export interface SignInput {
  readonly event: EncodedEvent;
  readonly deliveredAt: Date;
  readonly mutation?: SignatureMutation;
}

export interface SignedRequest {
  readonly body: Uint8Array;
  readonly headers: Readonly<Record<string, string>>;
}

export type SignatureMutation =
  | { readonly kind: "wrong_secret" }
  | { readonly kind: "changed_body" }
  | { readonly kind: "missing_header" }
  | { readonly kind: "malformed_header" }
  | { readonly kind: "stale_timestamp"; readonly ageMs: number };
```

Built-ins:

```ts
stripe({ secret, path?: "/webhooks/stripe" });
github({ secret, eventName, path?: "/webhooks/github" });
customProvider<TEvent>({ id, path, encode, signature? });
```

## Scenario DSL

```ts
export declare function defineScenario<TContext = void>(definition: {
  readonly name: string;
  readonly seed?: string | number;
  readonly deliveries: readonly DeliveryDefinition[];
  readonly assertions?: readonly AssertionDefinition[];
}): ScenarioDefinition<TContext>;

export type DeliveryDefinition =
  | SingleDelivery
  | DuplicateDelivery
  | ConcurrentDeliveryGroup
  | OrderedDeliverySequence;
```

Canonical example:

```ts
export default defineScenario({
  name: "invoice is fulfilled exactly once",
  seed: "invoice-once-v1",
  deliveries: [
    {
      kind: "duplicate",
      provider: "stripe",
      event: invoicePaid,
      count: 5,
      concurrency: 5,
      timeoutMs: 200,
      retry: {
        maxAttempts: 2,
        delaysMs: [50],
        on: ["timeout", "network_error", "status_5xx"],
      },
    },
  ],
  assertions: [
    expectState("orders", async (state, check) => {
      check.equal(state.ordersByInvoice[invoicePaid.id], 1);
      check.equal(state.fulfillmentJobs, 1);
    }),
  ],
});
```

Important semantics:

- `duplicate` preserves provider event/delivery identity across attempts unless the provider's real semantics require a separate attempt field.
- `concurrent` establishes a dispatch barrier; it does not claim simultaneous CPU execution.
- `sequence` accepts explicit declaration order and a separate delivery order, enabling `1, 3, 2`.
- Retry attempts preserve the logical event identity and are recorded separately.
- Invalid signatures are expressed with `signature` mutation on a delivery.

## Assertions

```ts
export interface StateAdapter<TState> {
  readonly name: string;
  read(context: StateReadContext): Promise<TState>;
  sanitize?(state: TState): unknown;
  dispose?(): Promise<void>;
}

export interface StateReadContext {
  readonly runId: string;
  readonly scenarioName: string;
  readonly signal: AbortSignal;
}

export declare function expectState<TState>(
  adapterName: string,
  assertion: (state: TState, check: StateCheck) => void | Promise<void>,
  options?: { eventually?: { timeoutMs: number; intervalMs: number } },
): AssertionDefinition;

export interface StateCheck {
  equal<T>(actual: T, expected: T, message?: string): void;
  deepEqual<T>(actual: T, expected: T, message?: string): void;
  match(actual: string, expected: RegExp, message?: string): void;
  satisfy<T>(actual: T, predicate: (value: T) => boolean, message: string): void;
}
```

Response assertions cover status, headers, outcome kind, and duration boundaries. They are useful evidence but do not replace state assertions.

## Programmatic execution

```ts
export interface RunOptions {
  readonly seed?: string | number;
  readonly signal?: AbortSignal;
  readonly reporter?: Reporter;
}

export interface RunResult {
  readonly schemaVersion: 1;
  readonly runId: string;
  readonly scenario: string;
  readonly seed: string;
  readonly status: "passed" | "failed" | "error";
  readonly attempts: readonly SanitizedAttempt[];
  readonly assertions: readonly AssertionResult[];
  readonly startedAt: string;
  readonly durationMs: number;
}

export declare function runScenario(
  scenario: ScenarioDefinition,
  config: WebhookLabConfig,
  options?: RunOptions,
): Promise<RunResult>;
```

Expected assertion failures resolve to a `RunResult` with `status: "failed"`. Invalid definitions, missing secret environment variables, unsafe targets, reporter failures, and internal faults reject with a typed `WebhookLabError` carrying a stable `code`. Secret material never appears in its message or metadata.

## Stability policy

During 0.x, documented exports and report schemas may change only with release notes and a migration example. From 1.0, removals require deprecation in a prior minor release. Internal modules are inaccessible through package exports.
