# WebhookLab

Deterministic local reliability testing for Node.js webhooks, with business-state assertions.

WebhookLab delivers synthetic Stripe, GitHub, or custom webhook events to your local application. Exercise concurrent duplicates, ordering, retries, timeouts, and signature failures without provider accounts or external services.

```sh
pnpm add -D webhooklab
pnpm exec webhooklab init
pnpm exec webhooklab validate
pnpm exec webhooklab plan examples/payment.webhook.mjs
pnpm exec webhooklab run
```

Add a `webhooklab.config.mjs` for your loopback handler and a `*.webhook.mjs` scenario for the deliveries and state assertions you want to verify. Keep signing material in environment variables; WebhookLab redacts registered secret values from terminal output, errors, and JSON reports.

Commands: `init`, `validate`, `plan`, `run`, and `providers`. JSON reports use the versioned [`report-v1.schema.json`](./schemas/report-v1.schema.json). See the [full README](https://github.com/sakib-maho/webhooklab#readme), [SDK contract](https://github.com/sakib-maho/webhooklab/blob/main/SDK.md), and [CLI contract](https://github.com/sakib-maho/webhooklab/blob/main/CLI.md).

Requires Node.js 22.18+ or maintained LTS 24/26. WebhookLab runs locally, has no telemetry, and does not require an account, tunnel, or hosted service.

MIT License. See [`LICENSE`](./LICENSE).
