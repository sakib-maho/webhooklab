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

Status: complete and merged to `main` at merge commit `d239925` after owner approval at `607c7a8`; PR #2 CI passed all six Node.js 22/24 Linux/macOS/Windows jobs.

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

Status: complete and merged to `main` at merge commit `f853d1e` after PR #3 approval at `22fe8d3`; six Node.js 22/24 Linux/macOS/Windows CI jobs passed at final head (workflow run `49470248102`).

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

Local verification on Node.js 24.2.0: `pnpm install --frozen-lockfile --offline`, `pnpm lint`, `pnpm typecheck`, `pnpm build`, `pnpm test` (82 tests; all 68 Phase 2 tests preserved), package tarball consumer checks, and `git diff --check` passed. PR #3 run `49470248102` passed six Node.js 22/24 Linux/macOS/Windows CI jobs. Full Phase 3 contract evidence is recorded in PR #3.

## Phase 4 — v1 hardening and release

Status: implementation and verification complete on `feat/phase-4-release-hardening` at `7575c74`; PR #4 is open for review. All ten jobs passed on both push run `49474722727` and PR run `49474728658`. No release tag or publication has been created.

Goal: publish a small, supportable 1.0 rather than broaden scope.

Scope:

- compatibility matrix for all currently maintained Node.js LTS releases;
- measured 1,000-delivery loopback soak test and resource cleanup verification;
- public API, CLI, report schema, package export, and production dependency audit;
- package metadata, changelog, license, professional README, quick-start, contribution guide, and security policy;
- offline packed-consumer SDK, declaration, and CLI verification;
- workflow-dispatch npm trusted publishing with provenance and protected environment gating.

Acceptance criteria:

- [x] Official Node.js release information was checked on 2026-12-15; maintained LTS majors 22, 24, and 26 passed CI on Linux, macOS, and Windows.
- [x] A 1,000-delivery local soak benchmark records actual throughput, duration, memory observations, bounded concurrency, adapter disposal, and resource cleanup.
- [x] Public SDK and CLI contracts, report schema, export map, package metadata, and production dependencies receive a documented audit.
- [x] npm package name `webhooklab` availability is checked against the registry; repeat this immediately before reservation/publication.
- [x] Packed package contents include the v1 metadata, license, changelog, README, declarations, SDK exports, report schema, and executable; internal exports remain blocked.
- [x] An empty isolated consumer installs the packed tarball, compiles a strict TypeScript SDK example, imports public exports, and runs every CLI command; the test suite separately verifies zero non-loopback Fetch requests while offline.
- [x] Production dependency audit has no unresolved high/critical findings; any exception includes a written risk decision.
- [x] Repository release automation uses GitHub OIDC with npm provenance, stores no long-lived npm token, requires the protected environment's owner approval, and has no automatic tag/push trigger. npm-side trusted-publisher binding is a pre-release setup step after the package exists.
- [x] `SECURITY.md` documents private vulnerability reporting and the secret-handling threat model; GitHub private vulnerability reporting is enabled.
- [x] Automated offline test verification blocks non-loopback Fetch calls; source/docs review confirms zero telemetry, no account requirement, and no dashboard or hosted product.
- [x] Changelog, license, professional README, quick-start examples, `CONTRIBUTING.md`, and `SECURITY.md` are checked in and included appropriately in package metadata.
- [x] No release tag, npm publication, dashboard, hosted service, or new product feature is created as part of Phase 4 implementation.

### Measured local soak result

Command: `pnpm soak` (after `pnpm build`). The soak command ran 10 trials of 1,000 synthetic webhook requests each (10,000 total) to an ephemeral local HTTP fixture, with a 4 ms fixture response delay and a 32-request concurrency limit. Environment: Node.js v24.2.0, macOS `darwin-arm64` (December 15, 2026).

- Observed peak concurrency: 32; every trial recorded 1,000 requests and passed the state count assertion.
- Trial durations: 205–252 ms; median 224 ms. Median rounded per-trial throughput: 4,508 deliveries/s. Total suite elapsed 2,547 ms, or 3,926 deliveries/s including GC and between-trial pauses.
- RSS: 31.54 MiB before, 187.17 MiB peak, 173.21 MiB after. Heap: 12.02 MiB before, 69.53 MiB peak, 15.73 MiB after; after-GC per-trial heap ranged from 14.06 to 15.04 MiB. RSS varied from 119.06 to 186.89 MiB after trials 1–7 and settled around 173 MiB for trials 8–10.
- Cleanup: 10/10 adapter disposals, zero fixture sockets after close, server closed, zero in-flight fixture requests.
- Limitation: this is one developer Mac and Node patch, with a synthetic in-process loopback receiver, no TLS or application database, deliberate per-request delay, and forced GC between trials. The result is an observed baseline, not a production throughput guarantee or a claim that every application has bounded memory.

### Contract, package, and security audit

The v1 audit reviewed the root SDK declarations and exports, the 5 CLI commands and documented exit/output contracts, report-v1 schema and sanitization, config/scenario boundaries, package contents and metadata, and runtime dependency graph. The package exposes only `.`, the CLI and implementation files ship in the tarball, and internal import paths remain blocked. Production dependencies are `commander@14.0.2` and `zod@4.6.7`; `pnpm audit --prod --audit-level high` reported no known vulnerabilities. The package includes MIT license text, README, changelog, declarations, executable, and report schema. No telemetry, account access, external provider request, dashboard, or hosted feature was found in the offline workflow.

The npm registry returned HTTP 404 for `webhooklab` on 2026-12-15. This does not reserve the name; the checked-in manual release workflow repeats the name/version check immediately before publishing. GitHub's `npm-publish` environment is configured with a required owner reviewer. The repository-side OIDC/provenance workflow and reviewer gate are configured; npm-side trusted-publisher binding cannot be created or verified until the package exists on npm. The one-time owner bootstrap (placeholder prerelease, `npm trust github`, then the workflow publishes `1.0.0` with provenance) is documented in `RELEASING.md`. No tag or publication was made. Publication remains a separate owner decision after final review.

### Phase 4 local verification

On Node.js v24.2.0, the following commands passed locally: `pnpm install --frozen-lockfile --offline`, `pnpm lint`, `pnpm typecheck`, `pnpm build`, `pnpm test` (84 tests, preserving all 83 prior tests), `pnpm soak`, `pnpm verify:pack`, `pnpm audit --prod --audit-level high`, `node scripts/check-npm-name.mjs`, and `git diff --check`. The offline test guard observed zero non-loopback Fetch requests. Hosted CI separately passed all ten jobs on both push run `49474722727` and pull request run `49474728658`: nine cross-platform Node.js 22/24/26 jobs plus the production dependency audit. These hosted results apply to head `7575c74` before this roadmap-only verification record.

## Explicitly later, only with evidence

- More provider presets.
- Property-based scenario generation and shrinking.
- Persistent local capture/replay.
- A stable third-party provider plugin API.
- Framework-specific state-adapter examples.

These require user evidence and separate design records. A dashboard, hosted service, tunnel, distributed scheduler, and cloud account system are not roadmap items.
