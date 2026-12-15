# Public SDK Specification

Status: Phase 2 public contract for `webhooklab` 0.x. The exposed implementation is narrower than the eventual CLI specification; only exports listed below are implemented.

## Import surface

```ts
import {
  defineConfig,
  defineScenario,
  expectResponseStatus,
  expectState,
  runScenario,
  customProvider,
  stripe,
  github,
  verifyStripeSignature,
  verifyGitHubSignature,
  SecretRegistry,
  WebhookLabError,
  WebhookLabExecutionError,
  type StateAdapter,
  type RunResult,
  type WebhookLabConfig,
  type WebhookLabConfigInput,
  type WebhookEvent,
  type WebhookProvider,
} from "webhooklab";
```

No class construction is required for common use. `defineConfig` validates structure and URL safety basics and returns the caller's object without freezing or mutating it. Loopback policy is enforced when a project is loaded or run so the CLI's explicit `--allow-remote` opt-in can be applied first; SDK execution still denies remote targets by default. `defineScenario` returns the scenario unchanged; `compileScenario` validates, detaches, and deeply freezes its own immutable plan. These helpers do not perform I/O. `runScenario` is the explicit I/O boundary.

## Configuration

```ts
export interface WebhookLabConfig {
  target: {
    baseUrl: string;
    allowRemote?: boolean;       // default false
    followRedirects?: boolean;   // default false
    defaultTimeoutMs?: number;   // default 5_000
  };
  providers: Record<string, WebhookProvider>;
  state?: Record<string, StateAdapter<unknown>>;
  maxDeliveries?: number;
  maxConcurrency?: number;
  secretRegistry?: SecretRegistry;
}

export declare function defineConfig(
  config: WebhookLabConfigInput,
): WebhookLabConfig;
```

Implementation schemas reject unknown keys. Custom, Stripe, and GitHub providers use in-memory string or byte-array secrets registered for redaction immediately. Event encoding serializes the validated `WebhookEvent` once to UTF-8 JSON; those exact bytes are sent and signed:

```ts
const secret = process.env.WEBHOOK_SECRET;
if (secret === undefined) throw new Error("Set WEBHOOK_SECRET before loading this config");
customProvider({ id: "custom", hmac: { secret, header: "x-signature" } });
```

CLI options never accept literal signing secrets. The SDK does not freeze or mutate caller-owned configuration objects.

## Provider contract

```ts
export interface WebhookProvider {
  readonly id: string;
  readonly path?: string;
  readonly sensitiveHeaders?: readonly string[];
  readonly supportedSignatureMutations?: readonly SignatureMutation["kind"][];
  registerSecrets?(registry: SecretRegistry): void;
  encode(event: WebhookEvent): EncodedEvent;
  sign(event: EncodedEvent, deliveredAt: Date, mutation?: SignatureMutation): SignedRequest;
}
```

`registerSecrets` lets the runner or CLI add provider-owned signing material to a shared `SecretRegistry` without exposing secret bytes. Built-in providers implement it. `loadProject(configPath, scenarioPath, { allowRemote, cacheKey })` accepts the CLI's explicit remote-target opt-in and a per-run module cache key; loaded config objects are detached into a fresh config wrapper and are not frozen.

```ts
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

```

Custom provider options:

```ts
customProvider({
  id: "custom",
  path: "/webhooks",
  headers: { "x-source": "test" },
  hmac: { secret: "local-test-secret", header: "x-signature", algorithm: "sha256", encoding: "hex", prefix: "sha256=" },
  secretRegistry,
});
```

The HMAC supports SHA-256/SHA-512, hex/base64 encoding, a prefix, and a custom signing-input callback. Provider signatures use the exact encoded body bytes.
The provider `path` is used as the default request path; an explicit delivery `path` overrides it.

```ts
stripe({ secret: process.env.STRIPE_WEBHOOK_SECRET!, path: "/webhooks/stripe", secretRegistry });
github({ secret: process.env.GITHUB_WEBHOOK_SECRET!, eventName: "issues", path: "/webhooks/github", secretRegistry });
```

Stripe adds `Stripe-Signature: t=<unix-seconds>,v1=<hex HMAC-SHA256>` over UTF-8 `<t>.<raw-body>`. GitHub adds `X-Hub-Signature-256: sha256=<hex HMAC-SHA256>`, `X-GitHub-Event`, and `X-GitHub-Delivery` equal to the event id. Duplicate and retry requests retain logical identity. `RunOptions.clock` supplies deterministic run metadata and signing time; it defaults to the system clock and is sampled once at run start and once per HTTP attempt.

`verifyStripeSignature(rawBody, header, secret, { now, toleranceSeconds })` and `verifyGitHubSignature(rawBody, header, secret)` verify exact bytes and return `false` for malformed, missing, or incorrect headers. Digests must be lowercase hex, as Stripe and GitHub emit and compare them. Stripe defaults to a 300-second past-age tolerance; zero disables age checks. Future timestamps are accepted, matching stripe-node. Both helpers validate digest lengths before `timingSafeEqual`. Signature mutation supports Stripe-only `{ kind: "stale_timestamp", ageMs }`; providers that declare `supportedSignatureMutations` have unsupported mutations rejected in preflight with `UNSUPPORTED_SIGNATURE_MUTATION`; providers that omit the field keep the Phase 1 behavior and receive every mutation. A `clock` that is not a function, throws, or returns an invalid date rejects with `WebhookLabExecutionError` code `INVALID_CLOCK` before any request.

## Scenario DSL

```ts
export declare function defineScenario<T extends ScenarioDefinition>(definition: T): T;

export interface ScenarioDefinition {
  readonly name: string;
  readonly seed?: string | number;
  readonly deliveries: readonly DeliveryInput[];
  readonly assertions?: readonly AssertionDefinition<never>[];
}

export type DeliveryDefinition = DeliveryInput;
export type WebhookEvent = { readonly id: string; readonly type: string; readonly created?: number; readonly data: unknown };
export type DeliveryInput =
  | { readonly kind: "single"; readonly provider: string; readonly event: WebhookEvent; readonly path?: string; readonly timeoutMs?: number; readonly retry?: RetryPolicy; readonly signature?: SignatureMutation }
  | { readonly kind: "duplicate"; readonly provider: string; readonly event: WebhookEvent; readonly count: number; readonly concurrency?: number; readonly path?: string; readonly timeoutMs?: number; readonly retry?: RetryPolicy; readonly signature?: SignatureMutation }
  | { readonly kind: "sequence"; readonly provider: string; readonly events: readonly WebhookEvent[]; readonly order: readonly number[]; readonly path?: string; readonly timeoutMs?: number; readonly retry?: RetryPolicy; readonly signature?: SignatureMutation };
export interface RetryPolicy {
  readonly maxAttempts: number;
  readonly delaysMs: readonly number[];
  readonly on: readonly ("timeout" | "network_error" | "status_5xx")[];
}
export type SignatureMutation = { readonly kind: "wrong_secret" | "changed_body" | "missing_header" | "malformed_header" };
```

Phase 1 `DeliveryDefinition` is the `DeliveryInput` union: `single`, `duplicate` (optional bounded `concurrency`), and `sequence` (an explicit permutation of event indexes). All deliveries support `path`, `timeoutMs`, `retry`, and signature mutation. `concurrent` is a duplicate option, not a separate kind. Invalid signatures support `wrong_secret`, `changed_body`, `missing_header`, and `malformed_header`.

Canonical example:

```ts
export default defineScenario({
  name: "invoice is fulfilled exactly once",
  seed: "invoice-once-v1",
  deliveries: [
    {
      kind: "duplicate",
      provider: "custom",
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
- `duplicate.concurrency` sets the in-flight bound; each group is dispatched in stable index order and settles before the next group.
- `sequence.order` is a permutation of its declared events and can produce a delivery order such as `1, 3, 2`.
- Retry attempts preserve the logical event identity and are recorded separately.
- Invalid signatures are expressed with `signature` mutation on a delivery.

## Assertions

```ts
export interface StateAdapter<TState> {
  readonly name: string;
  read(context: StateReadContext): Promise<TState>;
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
  options?: {
    timeoutMs?: number;
    intervalMs?: number;
    eventually?: { timeoutMs: number; intervalMs: number };
  },
): AssertionDefinition;

export declare function expectResponseStatus(expectedStatus: number, name?: string): AssertionDefinition;

export interface StateCheck {
  equal<T>(actual: T, expected: T, message?: string): void;
  deepEqual<T>(actual: T, expected: T, message?: string): void;
  match(actual: string, expected: RegExp, message?: string): void;
  satisfy<T>(actual: T, predicate: (value: T) => boolean, message: string): void;
}
```

`StateCheck.match` resets regular expression state before testing. `eventually` repeats the state read and assertion until it passes or its deadline expires; adapter exceptions reject execution as typed errors rather than being reported as ordinary mismatches. The legacy `timeoutMs` and `intervalMs` options provide the same polling behavior. Phase 1 never includes application state in reports.

Phase 1 implements `expectResponseStatus`, which checks the final attempt for every delivery (so a configured retry can recover from an earlier 5xx). It does not yet implement response header, outcome-kind, or duration assertions. Response assertions are useful evidence but do not replace state assertions.

## Programmatic execution

```ts
export interface RunOptions {
  readonly seed?: string | number;
  readonly signal?: AbortSignal;
  readonly clock?: () => Date;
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

export declare function runScenario(
  scenario: ScenarioDefinition,
  config: WebhookLabConfig,
  options?: RunOptions,
): Promise<RunResult>;
```

`RunResult.startedAt` is an ISO-8601 timestamp captured when execution begins. Expected assertion mismatches resolve to a `RunResult` with `status: "failed"`; passing assertions resolve with `status: "passed"`. Execution errors do not masquerade as assertion failures and do not produce a `RunResult`: config and scenario validation throw `WebhookLabError`, and runtime execution failures reject with `WebhookLabExecutionError`, both carrying a stable `code`. Their messages are normalized and redacted; raw exception objects and secret metadata are never exposed. Phase 1 has no reporter hook yet.

Each sanitized attempt contains `deliveryIndex`, `eventId`, `attempt`, `outcome` (`response`, `timeout`, `network_error`, or `aborted`), optional HTTP `status`, `durationMs`, `ambiguous`, and sanitized request headers. Response bodies and response headers are not included.

`SecretRegistry` registers raw secret strings or bytes and derived signatures. It redacts raw UTF-8, hex, base64, base64url, URL-encoded, and form-encoded spellings from diagnostics and report fields. Pass the same registry to `customProvider({ secretRegistry })` and `defineConfig({ secretRegistry })` to cover provider material and execution output. Provider-declared sensitive headers are redacted even without a shared registry.

Redirect policy is explicit: `followRedirects: true` is rejected with `UNSAFE_REDIRECTS` in Phase 1. Fetch uses `redirect: "manual"`; a 3xx is recorded as a response and is not followed or retried. This avoids forwarding signed headers or credentials to another origin.

Plans store deterministic millisecond offsets per group. A sequence gets offsets `0, 1, 2, ...` and runs in order. Duplicate groups use stable dispatch slots based on their declared concurrency (`0, 0, 1, 1, ...` for concurrency two); groups execute in declaration order and settle before the next group. Retries stay within their delivery slot and retain logical event identity. The plan is detached from caller-owned event objects before it is frozen.

## Stability policy

During 0.x, documented exports and report schemas may change only with release notes and a migration example. From 1.0, removals require deprecation in a prior minor release. Internal modules are inaccessible through package exports.
