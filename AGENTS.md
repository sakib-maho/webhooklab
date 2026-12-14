# AGENTS.md

These instructions apply to the entire repository.

## Mission

Build WebhookLab as a local-first Node.js reliability test harness for webhook consumers. Optimize for deterministic execution, business-state correctness, type safety, security, extensibility, and testability—in that order. Keep the product small.

Read `ARCHITECTURE.md`, `SDK.md`, `CLI.md`, and the current phase in `ROADMAP.md` before changing public behavior. Architecture/specification changes precede feature implementation.

## Non-negotiable scope

- The default workflow must work offline against a local application without accounts, cloud services, tunnels, or paid APIs.
- Do not add a dashboard, hosted service, production gateway, database server, queue, telemetry, update check, or unrelated infrastructure.
- Never expose signing secrets, authorization values, cookies, raw environment values, connection strings, or configured sensitive fields in logs, reports, errors, fixtures, or snapshots.
- Do not contact real webhook providers in tests.
- Business-state assertions are a core feature, not an example layered on HTTP assertions.

## Engineering rules

- Use strict TypeScript and ESM. Do not use `any`; prefer `unknown` plus narrowing. Do not use non-null assertions without a documented invariant.
- Use pnpm workspaces and keep the lockfile committed. Add a dependency only when the standard library or existing dependency cannot meet the requirement and document the reason.
- Required stack: Vitest, Zod, Commander.js, native Fetch, and `node:crypto`.
- Validate external inputs once at boundaries with Zod. Infer types from schemas where that keeps one source of truth.
- Keep the core independent from CLI, filesystem discovery, concrete providers, and application adapters.
- Preserve exact request bytes for signing. Never parse and reserialize a body between encoding and signature generation.
- Use seeded randomness only. Never let `Math.random()`, current time, locale, unordered object traversal, or completion order silently determine a plan.
- Model timeout as unknown application outcome, not failed side effect.
- Make failure modes typed and explicit. Never swallow errors or silently fall back.
- Prefer immutable definitions and pure plan compilation; keep network and filesystem I/O at obvious edges.
- Public API, CLI, report schema, and provider-semantic changes require corresponding specification updates.

## Security review triggers

Changes to signing, secret loading, redaction, target URL checks, redirects, body reporting, error serialization, config loading, or plugin execution require focused security tests. Use constant-time comparison for MACs after validating equal lengths. Default-deny remote targets and redirects.

When adding an output field, assume it can contain a secret until a test proves sanitization. Raw execution objects must never reach reporters.

## Tests required by change type

- Plan/scheduling change: seed stability, ordering, fake-clock unit tests, and loopback integration test.
- Provider change: synthetic golden vector, byte-change negative test, identity/retry semantics, and redaction canary.
- CLI change: spawned-binary test for stdout, stderr, exit code, and signal/error behavior.
- Public API change: type-level compilation example and export-map contract test.
- State assertion change: passing, mismatch, eventual success, deadline, adapter error, sanitization, and disposal tests.
- Reporter/error change: terminal and JSON snapshots plus raw/hex/base64/URL-encoded canary scans.

Do not claim success without naming the commands run and their results. During documentation-only Phase 0, run all available document consistency and repository checks and state that runtime tests do not yet exist.

## Change discipline

- Keep commits small and phase-oriented. Do not combine architecture changes with feature implementation.
- Do not edit unrelated user changes or use destructive Git commands.
- Record a design decision in `ARCHITECTURE.md` when it changes a boundary, invariant, security rule, or public semantic.
- Stop and request owner review at the Phase 0 gate before starting implementation.
