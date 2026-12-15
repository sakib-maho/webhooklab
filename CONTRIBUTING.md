# Contributing

WebhookLab is a small local-first Node.js library. Read [AGENTS.md](./AGENTS.md), [ARCHITECTURE.md](./ARCHITECTURE.md), [SDK.md](./SDK.md), [CLI.md](./CLI.md), and [ROADMAP.md](./ROADMAP.md) before changing behavior.

## Setup and checks

Use the pinned pnpm version and committed lockfile:

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm lint
corepack pnpm typecheck
corepack pnpm test
corepack pnpm build
corepack pnpm soak
corepack pnpm verify:pack
```

Tests use loopback fixtures only. `pnpm test` launches Vitest with an outbound Fetch guard; do not add tests that contact real providers or external hosts. Provider behavior requires independent synthetic vectors, body mutation negatives, identity/retry checks, and secret canaries.

## Change expectations

- Use strict TypeScript, ESM, Zod at input boundaries, native Fetch, and `node:crypto`.
- Keep caller-owned values untouched. Compile detached immutable plans and use seeded deterministic scheduling.
- Preserve raw request bytes when signing. Use timing-safe MAC comparison after checking lengths.
- Never log secrets, authorization values, cookies, raw configuration, or sensitive request fields.
- Add regression tests with every behavior change. Public behavior changes update SDK/CLI/schema documentation first.
- Keep scope small; no dashboard, hosted service, telemetry, account system, tunnel, or production gateway.

## Pull requests and release

Open a focused branch and pull request. CI must pass on Node.js 22, 24, and 26 across Linux, macOS, and Windows, plus the production dependency audit. Do not publish or create a release tag. Before an approved release, configure npm trusted publishing for this repository and `.github/workflows/publish.yml`, and configure the GitHub `npm-publish` environment with required owner reviewers. The workflow is manual, accepts only its exact version tag, rechecks registry availability, and uses OIDC instead of a long-lived npm token.

Release and first-publication steps are in [RELEASING.md](./RELEASING.md).
