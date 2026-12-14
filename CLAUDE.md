# CLAUDE.md

Follow [AGENTS.md](./AGENTS.md) as the canonical contributor policy. This file adds no alternate rules.

Before making changes:

1. Read `ARCHITECTURE.md`, `SDK.md`, `CLI.md`, and the active phase of `ROADMAP.md`.
2. State the intended scope, affected boundaries, invariants, and verification commands.
3. Confirm that the change belongs to the accepted roadmap phase.

For every change, preserve deterministic execution, exact raw bytes, typed failures, loopback-first safety, centralized redaction, and business-state assertions. Never print or persist secrets. Do not introduce a dashboard, hosted dependency, tunnel, account requirement, telemetry, or real-provider network call.

At completion, report files changed, tests/checks run, failures or omissions, and any public-contract or security impact. Feature implementation must not begin until the unchecked owner-review gate in Phase 0 is accepted.
