# WebhookLab

**Test webhook reliability against your application, including its business state.** WebhookLab runs deterministic scenarios locally so you can exercise duplicate deliveries, concurrency, event order, retries, timeouts, and signature failures without contacting a real provider.

An HTTP 200 is not proof that a webhook was handled correctly. WebhookLab can inspect application state after delivery and catch duplicate side effects such as creating five fulfillment jobs for one event.

## What it does

- Runs offline against a local Node.js application. No account, tunnel, hosted service, or paid API is required.
- Provides Stripe, GitHub, and configurable custom webhook signatures.
- Uses seeded plans, explicit scheduling, bounded concurrency, and typed execution outcomes.
- Checks HTTP responses and typed business-state assertions.
- Redacts signing secrets and signatures from terminal output, JSON reports, and errors.
- Offers `init`, `validate`, `plan`, `run`, and `providers` CLI commands.

WebhookLab is a test harness. It is not a webhook gateway or production delivery service.

## Requirements

Node.js 22.18 or later in the 22.x line, or 24.x/26.x LTS, and pnpm 9.15.5 or later. The CLI supports native TypeScript config loading on Node.js 22.18+, and CI verifies all three LTS lines on Linux, macOS, and Windows.

## Quick start

After the separately approved v1.0.0 publication, install the package in your application:

```sh
pnpm add -D webhooklab
pnpm exec webhooklab init
```

Edit `webhooklab.config.mjs` to point to your local handler and configure its provider. Keep signing material in environment variables; do not put secrets in scenarios. Define a `*.webhook.mjs` scenario and run:

```sh
pnpm exec webhooklab validate
pnpm exec webhooklab plan examples/payment.webhook.mjs
pnpm exec webhooklab run
```

For an executable exactly-once example, see [`examples/duplicate-once`](./examples/duplicate-once/README.md). Its fixture deliberately returns HTTP 200 for five concurrent deliveries while recording five side effects; the state assertion fails because it expected one.

JSON reports are versioned and validated against [`report-v1.schema.json`](./packages/webhooklab/schemas/report-v1.schema.json). They exclude payloads, raw configuration, signing material, and response bodies. Use `--reporter json --output report.json`; existing files are protected unless `--force` is explicit.

## Development

```sh
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm build
pnpm test          # network guard blocks remote Fetch calls during the suite
pnpm soak          # ten measured 1,000-delivery loopback runs
pnpm verify:pack   # install and exercise the generated v1 tarball offline
```

See [CONTRIBUTING.md](./CONTRIBUTING.md) for the development workflow and [SECURITY.md](./SECURITY.md) for private vulnerability reporting and secret-handling policy.

## Contracts and project status

- [Architecture and security decisions](./ARCHITECTURE.md)
- [SDK contract](./SDK.md)
- [CLI and report contract](./CLI.md)
- [Roadmap and acceptance evidence](./ROADMAP.md)
- [Changelog](./CHANGELOG.md)

Phase 4 hardening is under review. The `webhooklab` npm package name returned HTTP 404 on 2026-12-15. Availability can change and must be checked again immediately before reservation or publication. This repository does not publish automatically on push or tag creation; npm publication requires a protected environment approval and a separate owner-authorized release workflow.

## License

MIT. See [LICENSE](./LICENSE).
