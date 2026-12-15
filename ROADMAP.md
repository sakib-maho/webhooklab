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
- [x] Owner approved the contracts and authorized Phase 1 implementation on 2026-12-14.

Deliverable: documentation-only repository baseline.

## Phase 1 — Deterministic core and custom provider

Status: complete and merged to `main` at approved Phase 1 commit `45339e2` (merge commit `d4e7684`). Owner approved Phase 1 after Claude's final GO verdict at `45339e2`. Phase 1 includes deterministic plans, a custom provider, a native Fetch runner, typed business-state assertions, strict config/scenario schemas, real fixture-app integration coverage, package contracts, and CI for Node.js 22 and 24. Node.js 26 is unverified until Phase 4. CLI workflow expansion remains scheduled for Phase 3.

Goal: prove the execution model end to end with the fewest moving parts.

Scope:

- pnpm workspace and one publishable `webhooklab` package;
- strict TypeScript, ESM, Vitest, Zod, Commander;
- config/scenario loading and validation;
- immutable plan compiler and seeded scheduling;
- native Fetch runner with timeout and typed outcomes;
- custom unsigned/HMAC provider;
- response assertions and state adapter assertions;
- fixture application for black-box tests.

Acceptance criteria:

- [x] A clean checkout installs with the frozen lockfile and passes `pnpm lint`, `pnpm typecheck`, `pnpm test`, and `pnpm build` without internet after pnpm store priming (Node 24 local verification).
- [x] The same scenario and seed compile byte-for-byte equivalent sanitized plans across 100 consecutive runs.
- [x] Integration scenarios prove duplicate, concurrent, reordered, timeout, and retry behavior against a loopback fixture app.
- [x] A state adapter detects a duplicate side effect even when every HTTP response is 2xx.
- [x] Timeout evidence is represented as ambiguous delivery, and configured retry behavior is deterministic.
- [x] Unknown configuration keys and invalid scenarios fail before the first HTTP request.
- [x] Non-loopback targets are denied by default; redirects are never followed, and enabling redirect following is rejected in Phase 1.
- [x] Public type examples compile, internal modules cannot be imported through package exports, and public SDK functions carry TSDoc.
- [x] Secret canaries are checked in reports, assertion diagnostics, and signature headers.

Local verification on Node.js 24: `pnpm install --frozen-lockfile --offline --force`, `pnpm lint`, `pnpm typecheck`, `pnpm test` (52 tests), and `pnpm build` passed. A clean package tarball was installed offline into a temporary consumer; public SDK declarations compiled, runtime exports loaded, and internal subpaths were blocked. The plan suite verified 100 consecutive deterministic compiles. On commit `fb800ce`, all six CI jobs passed on both push and pull-request workflow runs (Node.js 22 and 24 on Ubuntu, macOS, and Windows). Full CLI functionality and machine reporters remain scheduled for Phase 3.

## Phase 2 — Stripe and GitHub fidelity

Status: complete on `feat/phase-2-provider-fidelity`; PR #2 CI passed all six Node.js 22/24 Linux/macOS/Windows jobs.

Goal: provide trustworthy built-in providers without adding network dependencies.

Scope:

- Stripe raw-body event encoding and `Stripe-Signature` generation;
- GitHub raw-body encoding and SHA-256 signature/delivery headers;
- valid, wrong-secret, changed-body, missing/malformed-header, and stale-timestamp mutations where applicable;
- synthetic fixture library.

Acceptance criteria:

- [x] Stripe and GitHub providers encode UTF-8 JSON once and sign the exact bytes; GitHub's published vector and a synthetic Stripe vector match independent Node.js Crypto calculations.
- [x] Independent loopback conformance receivers accept both provider requests; one-byte body mutation invalidates each original signature.
- [x] Stripe event identity/body survive retries while each attempt gets the timestamp from its sampled clock; GitHub delivery identity survives concurrent duplicates.
- [x] Fixed clocks produce stable timestamped signatures; Stripe stale-timestamp verification and unsupported GitHub mutation preflight are covered.
- [x] Invalid signature mutations cover wrong secret, changed body, missing header, and malformed header for both providers; no tests make external network calls or require real credentials.
- [x] Public verification helpers use timing-safe comparison only after digest length validation.
- [x] Raw secrets, provider signatures, hex/base64/URL-encoded forms are absent from sanitized reports and typed execution errors.
- [x] Root SDK exports, strict declarations, package tarball installation, runtime imports, and packed consumer compilation are verified.

Local verification on Node.js 24: `pnpm install --frozen-lockfile --offline`, `pnpm lint`, `pnpm typecheck`, `pnpm build`, `pnpm test` (68 tests; original 52 preserved), `git diff --check`, and offline tarball consumer runtime/declaration checks passed. PR #2 check run [49460514449](https://github.com/sakib-maho/webhooklab/actions/runs/49460514449) passed all six matrix jobs. No test contacted Stripe, GitHub, or an external host.

## Phase 3 — CLI and durable reports

Status: complete on `feat/phase-3-cli-reports`; local acceptance checks passed on Node.js 24. PR #3 is open and its six Node.js 22/24 Linux/macOS/Windows CI jobs passed at commit `f9efa24` (workflow run `49470058829`).

Goal: make the toolkit dependable for local workflows and CI.

Scope:

- `init`, `validate`, `plan`, `run`, and `providers` commands;
- versioned JSON reporter and polished terminal reporter;
- glob execution, rerun seeds, signal handling, and documented exit codes;
- CI examples for GitHub Actions using only the local application.

Acceptance criteria:

- [x] Black-box tests cover every command, option, output-stream rule, and exit code.
- [x] JSON output validates against the checked-in schema and remains stable for identical sanitized inputs except documented run metadata.
- [x] Failed reports include a copyable deterministic rerun command.
- [x] SIGINT aborts in-flight Fetch requests, disposes state adapters once, writes no partial JSON document, and exits 130.
- [x] Existing report files are not overwritten without `--force`.
- [x] Terminal, JSON, debug errors, and reporter-failure paths all pass redaction conformance tests.
- [x] A documented example catches an exactly-once business invariant failure under five concurrent duplicate deliveries.

Local verification on Node.js 24: `pnpm lint`, `pnpm typecheck`, `pnpm build`, `pnpm test` (82 tests, including an automated run of `examples/duplicate-once`; all 68 Phase 2 regression tests preserved), and `git diff --check` passed. The spawned CLI integration suite covers actual local HTTP execution and the example has also been manually run against its fixture app. A packed tarball installed offline into a temporary consumer; `webhooklab providers`, `init`, `validate`, `plan --json`, and packaged report schema were verified. At `f9efa24`, all six hosted CI jobs passed in [workflow run 49470058829](https://github.com/sakib-maho/webhooklab/actions/runs/49470058829).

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
