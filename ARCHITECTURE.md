# WebhookLab Architecture

Status: accepted initial design, 2026-12-14

## 1. Purpose and boundaries

WebhookLab tests whether a Node.js application remains correct when webhook delivery is unreliable. A test is a deterministic scenario containing signed HTTP deliveries, a schedule, and assertions over responses, attempts, and application-owned business state.

The first release:

- runs entirely on the developer's machine or CI runner;
- targets an already-running HTTP endpoint on loopback by default;
- models duplicates, concurrency, reordering, invalid signatures, timeouts, and retries;
- supports Stripe, GitHub, and user-defined providers;
- makes business-state assertions a first-class contract;
- emits terminal and versioned JSON reports with secrets redacted;
- does not capture internet traffic, expose a tunnel, provide a dashboard, or run a hosted control plane.

WebhookLab is a consumer test harness, not an outbound webhook delivery platform, reverse proxy, job queue, or production observability system.

## 2. Market evidence and differentiation

The comparison is based on public product documentation reviewed on 2026-12-14.

| Tool | Primary job | Local/offline | Reliability simulation | Business-state oracle |
| --- | --- | --- | --- | --- |
| Hookdeck CLI | Forward, inspect, and replay through Hookdeck sessions | Local target, cloud-mediated ingress/session | Replay and gateway retry policy | Not a first-class test contract |
| Svix Play/CLI | Hosted request debugger and localhost relay | Cloud-mediated | Forced/random HTTP failures and relay | Not a first-class test contract |
| webhook.site | Capture, inspect, transform, and forward requests | Self-hostable, UI-centered | Primarily inspection/replay | Not a first-class test contract |
| Stripe CLI | Provider-specific event trigger/forward workflow | Local forwarding, provider-oriented | Provider fixtures and resend workflows | Application-specific assertions are external |
| Webhook Reliability Workbench | Local capture, replay, signature, retry testing | Yes | Duplicates/retries/timeouts | Focused on delivery evidence rather than a typed state oracle |

Sources: [Hookdeck CLI](https://hookdeck.com/docs/cli), [Hookdeck Inspect](https://hookdeck.com/docs/inspect), [Svix Play](https://docs.svix.com/play), [webhook.site documentation](https://docs.webhook.site/), [Stripe CLI webhook testing](https://docs.stripe.com/webhooks/test), and [Webhook Reliability Workbench on npm](https://www.npmjs.com/package/@adamblansett/webhook-reliability-workbench).

The meaningful wedge is **deterministic reliability testing with application-owned state oracles**. Existing tools are strongest at capture, forwarding, inspection, or delivery infrastructure. WebhookLab treats a duplicate storm or reordered sequence as a reproducible test program and asks the important question: did the order, entitlement, ledger, email outbox, or other business state end correctly?

This differentiation depends on four promises:

1. The same scenario, seed, fixtures, and target behavior produce the same delivery plan and report ordering.
2. State is observed through user-supplied typed adapters; WebhookLab never requires database credentials or embeds database-specific logic.
3. Provider fidelity lives behind small adapters using exact raw bytes and Node.js Crypto.
4. Offline execution is the default and needs no account or network beyond the explicit target.

## 3. Naming decision

Direct registry checks on 2026-12-14 returned HTTP 404 for `webhooklab` and `webhook-lab`. GitHub reported no repository at `sakib-maho/webhooklab`. Search also found an unrelated project whose CLI examples use the `webhooklab` command, so command-name uniqueness is not asserted.

Decision:

- repository: `sakib-maho/webhooklab`;
- initial npm package and binary: `webhooklab`;
- TypeScript import surface: `webhooklab`;
- configuration: `webhooklab.config.ts`;
- scenario convention: `*.webhook.ts`.

Availability checks recorded the package name as available before the initial release; the `webhooklab` package has since been published as version `1.0.0`. Do not create a package family until separate versioning or dependency boundaries are proven necessary.

## 4. System context

```text
scenario + fixtures + provider secret references
                    |
                    v
       compiler -> deterministic delivery plan
                    |
                    v
             scheduler/runner ----native fetch----> local application
                    |                                  |
                    |                                  v
                    +---- response evidence       app-owned state
                    |                                  |
                    +<---- state adapter/oracle <------+
                    |
                    v
        redactor -> terminal / JSON report
```

Only the runner sends HTTP. Providers construct and sign immutable requests. Assertions observe normalized evidence or call the application's state adapter.

## 5. Repository and module boundaries

Use a pnpm workspace from day one while initially publishing a single package.

```text
apps/
  fixture-app/          # private black-box test application
packages/
  webhooklab/           # public SDK, CLI, providers, reporters
    src/
      core/             # scenario compilation and domain types
      providers/        # stripe, github, custom
      runner/            # scheduling, fetch, timeout ownership
      assertions/        # response and state assertion evaluation
      reporting/         # redaction and report serialization
      cli/               # Commander composition and exit mapping
test/
  conformance/           # provider and public-contract fixtures
```

Internal folders are not export paths. `package.json#exports` exposes only `.`, `./providers/stripe`, `./providers/github`, and `./providers/custom` if separate provider entry points are needed. The first implementation should prefer a single root export unless bundle or optional-dependency evidence says otherwise.

Dependency direction is one-way:

```text
cli -> core/runner/reporting -> provider contracts
                       assertions -> public state adapter
providers -> provider contract + node:crypto
```

Core never imports Commander, filesystem discovery, a concrete provider, or application code.

## 6. Domain model and execution semantics

### Scenario compilation

Configuration and scenarios are loaded, validated with Zod, and compiled before any request is sent. Compilation resolves event IDs, raw UTF-8 bodies, provider headers, delivery offsets, retry decisions, and assertion order into an immutable `DeliveryPlan`.

Invalid input fails before execution. Runtime schemas are the canonical boundary; public inferred types use `z.infer` where practical so runtime and compile-time contracts cannot drift.

### Determinism

- Every run has a printable seed. The default seed is stable for the scenario content; `--seed` overrides it.
- Randomized strategies use an internal seeded PRNG, never `Math.random()`.
- Each delivery group has deterministic offsets from its own start. Sequences receive offsets `0, 1, 2, ...`; duplicate groups receive dispatch slots `floor(deliveryIndex / concurrency)`. Stable declaration order breaks ties.
- A sequence is dispatched in order. A duplicate group makes deliveries eligible at deterministic dispatch offsets, subject to available concurrency. Groups execute in declaration order and settle before the next starts. Attempts are serialized in plan order; each attempt records its duration.
- Retry delays are applied inside a delivery slot after the selected outcome. Retries preserve event identity and do not reorder later slots within their concurrency worker.
- Phase 1 reports planned offsets and attempt durations; dispatch and completion timestamps remain future report fields.
- JSON arrays and object keys emitted by WebhookLab have stable ordering.

Determinism cannot guarantee identical application scheduling or wall-clock latency. A flaky target remains observable as a flaky target.

### Failure and timeout semantics

Each attempt ends in exactly one typed outcome: `response`, `timeout`, `network_error`, or `aborted`. A timeout is not treated as proof that the application did not apply the effect. Retry policy consumes the typed outcome and creates a later attempt only when the compiled policy permits it.

Assertions run after all planned deliveries settle. State polling uses a bounded interval and deadline. Exhaustion reports a redacted diagnostic; application state is never included in a Phase 1 report.

### Business-state assertions

The user owns state access:

```ts
interface StateAdapter<TState> {
  readonly name: string;
  read(context: StateReadContext): Promise<TState>;
  dispose?(): Promise<void>;
}
```

The adapter may call an internal test-only endpoint, query an in-memory repository, or use the application's own test helper. WebhookLab receives only the state needed for assertions. Adapters are instantiated in config code, never serialized into reports.

## 7. Provider model

`WebhookProvider` has two responsibilities: encode an event into exact raw bytes and sign those bytes for a named delivery instant. It does not deliver HTTP or decide retries.

- Stripe: `Stripe-Signature` with timestamped HMAC-SHA256; raw payload bytes are preserved; default fixtures use explicit event IDs and timestamps.
- GitHub: `X-Hub-Signature-256`, `X-GitHub-Event`, and `X-GitHub-Delivery`; HMAC-SHA256 over exact body bytes.
- Custom: caller supplies headers plus either unsigned mode or an HMAC definition (algorithm, header, encoding, prefix, and signing input callback).

Invalid-signature cases use provider-defined mutations. For custom `changed_body`, the provider signs the original bytes and mutates only the transmitted body; other mutations model wrong-secret, malformed-header, or missing-header behavior.

Provider conformance tests use published algorithms and checked-in, synthetic fixtures. No real provider credentials or network calls are permitted.

## 8. Security and privacy

Security rules are architectural, not reporter options:

- Secrets enter through environment-variable references or in-memory config and are never serialized.
- CLI flags do not accept literal secrets; they accept environment variable names.
- A central `SecretRegistry` stores sensitive byte sequences and derived encodings for redaction.
- Every reporter receives only `SanitizedRunReport`, never raw requests or config.
- Sensitive headers (`authorization`, `cookie`, `set-cookie`, provider signature headers, and provider-declared names) are replaced with `[REDACTED]`.
- Phase 1 omits request and response bodies, response headers, and application state from reports. Future body inclusion would require configured JSON-pointer redaction and a byte limit.
- Errors are normalized; arbitrary caught objects, request headers, environment values, and adapter connection strings are not stringified.
- Receiver-side fixture signature comparison uses `crypto.timingSafeEqual` after equal-length validation.
- Target URLs default to loopback. Non-loopback targets require `allowRemote: true`. Phase 1 rejects `followRedirects: true` with `UNSAFE_REDIRECTS`; native Fetch runs in manual-redirect mode and records 3xx responses without following or retrying them. This prevents forwarding signed headers to a redirect destination.
- Reports are written with restrictive file permissions where supported and never contain signing secrets.

A redaction conformance suite injects canary secrets in raw, hex, base64, and URL-encoded forms and proves they are absent from terminal output, JSON, errors, and snapshots.

## Phase 1 contract clarifications

The initial SDK sketch included a `RunResult.status: "error"` value while also specifying that typed execution failures reject `runScenario`. Phase 1 resolves that inconsistency by keeping `RunResult.status` to `"passed" | "failed"`: assertion mismatches resolve as failed reports; validation and execution faults reject with stable-code `WebhookLabError` or `WebhookLabExecutionError`. A rejected execution is not converted into an assertion result.

Phase 1 also adds `StateCheck.match`, bounded eventual state assertions, `RunResult.startedAt`, `expectResponseStatus`, and `SecretRegistry`. These additions are documented in `SDK.md`. Builders do not take ownership of or freeze caller-owned objects; scenario compilation clones JSON event data and freezes only the compiled plan.

## Phase 2 provider decisions

Stripe and GitHub providers serialize the validated event once as UTF-8 JSON and sign/send those exact bytes. Stripe signs `<unix timestamp>.<raw bytes>` and emits a `Stripe-Signature` timestamp and v1 HMAC-SHA256. GitHub signs only the raw bytes and emits `X-Hub-Signature-256`, `X-GitHub-Event`, and stable `X-GitHub-Delivery` equal to event id. The runner samples injected `RunOptions.clock` at run start and for every attempt; retries preserve identity while Stripe gets a new timestamp/signature when time advances. A fixed clock yields reproducible timestamped signatures.

Public verification helpers mirror receiver behavior: Stripe accepts a matching v1 among candidates and uses a 300-second past-age default (zero disables tolerance); future timestamps are accepted to match stripe-node. GitHub has no freshness timestamp. Both helpers compare equal-length digest bytes with `timingSafeEqual`. Stale timestamp mutation is Stripe-only; unsupported mutations fail preflight before network I/O. References: [Stripe webhook signatures](https://docs.stripe.com/webhooks), [Stripe endpoint troubleshooting](https://docs.stripe.com/webhooks/signature), [stripe-node Webhooks.ts](https://github.com/stripe/stripe-node/blob/master/src/Webhooks.ts), [GitHub validation](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries), [GitHub best practices](https://docs.github.com/en/webhooks/using-webhooks/best-practices-for-using-webhooks), and [GitHub payload headers](https://docs.github.com/en/webhooks/webhook-events-and-payloads).

## Phase 3 CLI and report decisions

The CLI remains a thin adapter around public SDK operations. Config/scenario discovery and glob expansion are deterministic, lexical, symlink-free, and exclude hidden/build/dependency directories. Scenario-level CLI concurrency is bounded to 1..32, defaults to one, and never alters delivery concurrency inside a compiled plan. Each scenario gets a separately loaded config module so its adapter lifecycle is scoped to one `runScenario` call.

The CLI only passes sanitized SDK results plus source metadata to terminal/JSON reporters. JSON v1 has a checked-in schema and excludes raw config, payloads, response headers, provider instances, and secrets. Failed scenarios carry the resolved seed and platform shell-quoted rerun arguments. A single abort controller handles SIGINT; active runs settle and dispose their adapters once, and interrupted output is suppressed. Report files use same-directory temporary files, mode 0600 where supported, exclusive atomic creation by default, and atomic replacement only with `--force`; temp files are removed on errors.

`defineConfig` validates config shape and URL syntax without enforcing loopback locality at module construction time. `loadProject` applies CLI target overrides before running the normal locality check, and `runScenario` always checks target safety before any request. This allows an explicit CLI `--allow-remote` flag without weakening the SDK's default-deny execution boundary.

## Phase 4 release and verification decisions

The package supports only the maintained Node.js LTS majors verified by the platform matrix. The package manifest uses an explicit major range, and CI tests each supported line on Linux, macOS, and Windows. Node.js 22 requires a minimum of 22.18 because the CLI supports native TypeScript config loading, which Node enabled by default in 22.18 ([official TypeScript runtime history](https://nodejs.org/api/typescript.html)). The current official release list identifies Node.js 22, 24, and 26 as LTS as of 2026-12-15: [Node.js release list](https://nodejs.org/en/about/previous-releases), [Node.js 26 LTS transition](https://nodejs.org/en/blog/release/v26.13.0).

The offline test wrapper injects a Node preload that rejects non-loopback native Fetch calls and records any such attempt; the suite fails if the marker is written. The 1,000-delivery soak uses only an ephemeral 127.0.0.1 server, verifies delivery totals and concurrency, samples memory, explicitly runs GC between trials when available, checks one disposal per run, and closes all fixture sockets. Results are measurements of the named host, not a throughput guarantee for customer applications.

`webhooklab@1.0.0` is published on npm with provenance. The initial npm trusted-publisher binding and protected `npm-publish` environment setup are complete. For subsequent releases, `.github/workflows/publish.yml` has no push or tag trigger: the owner must manually dispatch it from the exact version tag, and the GitHub `npm-publish` environment requires reviewer approval. The workflow validates the tag and package version, confirms the tagged commit is on `main`, checks that the version is not already published, and publishes through GitHub OIDC with npm provenance. No long-lived npm token is stored in the repository or workflow.

## 9. Configuration and compatibility

- Node.js support: maintained LTS lines 22, 24, and 26 as of 2026-12-15 ([official release list](https://nodejs.org/en/about/previous-releases)). The package supports these LTS majors and CI verifies each on Linux, macOS, and Windows. Recheck the official release schedule before each release; update the support range and matrix when a maintained LTS line changes.
- ESM-only package with strict TypeScript and declaration files.
- Native `fetch`, `AbortSignal.timeout` or an owned `AbortController`, and `node:crypto`; no HTTP/signature dependencies.
- Zod validates config, scenario inputs, provider fixtures, and persisted report schemas.
- Versioned report format begins at `schemaVersion: 1`.
- Semver applies to exports, CLI flags/exit codes, config schemas, provider behavior, and report schemas.
- Unknown config keys fail validation to catch misspellings.

## 10. Test strategy

1. Pure unit tests cover plan compilation, seed stability, ordering, retries, signature construction, and redaction. Exit-code mapping remains scheduled for Phase 3.
2. Contract tests compile TypeScript usage examples and assert public exports.
3. Provider conformance tests verify exact raw-byte signatures using synthetic golden vectors.
4. Integration tests run against `fixture-app` and assert duplicate suppression, concurrent races, reordering policy, invalid signature rejection, timeout ambiguity, and retry recovery.
5. Black-box CLI tests spawn the built binary, inspect stdout/stderr and exit codes, and compare versioned JSON reports.
6. Security tests scan every output channel for secret canaries and reject unintended remote targets/redirects.

Pure scheduler tests use a controllable fake clock at offset boundaries. HTTP integration tests use real loopback sockets to preserve native Fetch behavior.

## 11. Decisions deliberately deferred

- Persistent capture/replay storage, property-based scenario generation, more providers, and plugin discovery are post-v1 candidates.
- A stable provider interface is included now; dynamic third-party code loading is not.
- Database adapters are examples owned by users, not built-in packages.
- Tunneling, browser UI, distributed workers, telemetry, and cloud synchronization are out of scope.
