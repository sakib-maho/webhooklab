# WebhookLab

WebhookLab is a local-first reliability testing toolkit for Node.js webhook consumers. It runs deterministic delivery scenarios against a local application and verifies business state as well as HTTP behavior.

The project has merged deterministic local execution and Stripe/GitHub providers; Phase 3 is implementing the CLI and durable reports.

Contracts and delivery plan:

- [ARCHITECTURE.md](./ARCHITECTURE.md)
- [SDK.md](./SDK.md)
- [CLI.md](./CLI.md)
- [ROADMAP.md](./ROADMAP.md)

The planned initial release requires no account, tunnel, cloud service, or paid API.

## Status

Phase 3 implementation in progress. The command contract is in [CLI.md](./CLI.md). A working exactly-once duplicate assertion example is in [examples/duplicate-once](./examples/duplicate-once/README.md).

## License

Planned: Apache-2.0. A `LICENSE` file must be added before the first public release.
