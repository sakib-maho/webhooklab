# WebhookLab Roadmap

The roadmap is gated by observable acceptance criteria. A phase is complete only when every criterion is automated or explicitly documented as a manual release check. Feature implementation begins only after Phase 0 is accepted.

## Phase 0 — Architecture and contracts

Goal: freeze the smallest coherent v0 interface before runtime code.

Acceptance criteria:

- [x] Architecture defines scope, dependency boundaries, deterministic semantics, provider responsibilities, state oracles, and security controls.
- [x] SDK and CLI specifications define public names, typed outcomes, error behavior, output streams, and stable exit codes.
- [x] Competitive research identifies deterministic state-oracle testing as the product wedge and cites primary product documentation.
- [x] Exact npm names `webhooklab` and `webhook-lab` return 404, and target GitHub repository is absent, checked 2026-12-14.
- [x] Offline/no-account operation and exclusions (dashboard, tunnel, hosted service, infrastructure) are explicit.
- [x] Contributor instructions require strict TypeScript, redaction, boundary validation, tests, and architecture conformance.
- [ ] An owner reviews and accepts the contracts before Phase 1 implementation.

Deliverable: documentation-only repository baseline.

## Phase 1 — Deterministic core and custom provider

Goal: prove the execution model end to end with the fewest moving parts.

Scope:

- pnpm workspace and one publishable `webhooklab` package;
- strict TypeScript, ESM, Vitest, Zod, Commander;
- config/scenario loading and validation;
- immutable plan compiler and seeded scheduling;
- native Fetch runner with timeout and typed outcomes;
- custom unsigned/HMAC provider;
- response assertions, state adapter assertions, terminal reporter;
- fixture application for black-box tests.

Acceptance criteria:

- A clean checkout installs with the frozen lockfile and passes `pnpm lint`, `pnpm typecheck`, `pnpm test`, and `pnpm build` without internet after pnpm store priming.
- The same scenario and seed compile byte-for-byte equivalent sanitized plans across 100 consecutive runs.
- Integration scenarios prove duplicate, concurrent, reordered, timeout, and retry behavior against a loopback fixture app.
- A state adapter detects a duplicate side effect even when every HTTP response is 2xx.
- Timeout evidence is represented as ambiguous delivery, and configured retry behavior is deterministic.
- Unknown configuration keys and invalid scenarios fail before the first HTTP request.
- Non-loopback targets and redirects fail closed without explicit opt-in.
- Public type examples compile, internal modules cannot be imported through package exports, and all public APIs have TSDoc.
- Canary secrets do not appear in terminal output, thrown errors, or snapshots.

## Phase 2 — Stripe and GitHub fidelity

Goal: provide trustworthy built-in providers without adding network dependencies.

Scope:

- Stripe raw-body event encoding and `Stripe-Signature` generation;
- GitHub raw-body encoding and SHA-256 signature/delivery headers;
- valid, wrong-secret, changed-body, missing/malformed-header, and stale-timestamp mutations where applicable;
- synthetic fixture library.

Acceptance criteria:

- Provider golden vectors match independently computed Node.js Crypto values for exact raw bytes.
- Changing one body byte invalidates the original signature in conformance receivers.
- Duplicate/retry deliveries preserve each provider's logical identity semantics.
- Fixed clocks make timestamped signatures deterministic.
- No test contacts Stripe, GitHub, or any external host and no real credentials are required.
- Signature comparisons supplied by WebhookLab helpers are timing-safe after length validation.
- Every signature/header value and its common encodings pass the output canary scan.

## Phase 3 — CLI and durable reports

Goal: make the toolkit dependable for local workflows and CI.

Scope:

- `init`, `validate`, `plan`, `run`, and `providers` commands;
- versioned JSON reporter and polished terminal reporter;
- glob execution, rerun seeds, signal handling, and documented exit codes;
- CI examples for GitHub Actions using only the local application.

Acceptance criteria:

- Black-box tests cover every command, option, output-stream rule, and exit code.
- JSON output validates against the checked-in schema and remains stable for identical sanitized inputs except documented run metadata.
- Failed reports include a copyable deterministic rerun command.
- SIGINT aborts in-flight Fetch requests, disposes state adapters once, writes no partial JSON document, and exits 130.
- Existing report files are not overwritten without `--force`.
- Terminal, JSON, debug errors, and reporter-failure paths all pass redaction conformance tests.
- A documented example catches an exactly-once business invariant failure under five concurrent duplicate deliveries.

## Phase 4 — v1 hardening and release

Goal: publish a small, supportable 1.0 rather than broaden scope.

Scope:

- compatibility matrix for supported active Node.js LTS releases;
- performance and soak tests;
- public API/report schema review;
- supply-chain and release automation;
- complete examples and security policy.

Acceptance criteria:

- Package and repository name availability is rechecked immediately before reservation/publication.
- Package provenance, contents, license, exports, declarations, executable, and README are inspected from `pnpm pack` output.
- The packed tarball installs into an empty fixture project and its SDK and CLI smoke tests pass.
- Duplicate storms of 1,000 local deliveries complete within a documented baseline without unbounded memory growth or leaked handles.
- Dependency audit has no unresolved high/critical production vulnerabilities; exceptions require a written risk decision.
- Supported Node.js versions pass the full CI matrix on Linux, macOS, and Windows.
- SECURITY.md documents private vulnerability reporting and the secret-handling threat model.
- A release checklist confirms zero telemetry, zero account requirement, zero external calls in the offline suite, and no dashboard/hosted components.

## Explicitly later, only with evidence

- More provider presets.
- Property-based scenario generation and shrinking.
- Persistent local capture/replay.
- A stable third-party provider plugin API.
- Framework-specific state-adapter examples.

These require user evidence and separate design records. A dashboard, hosted service, tunnel, distributed scheduler, and cloud account system are not roadmap items.
