# CLI Specification

Status: pre-implementation contract for the `webhooklab` binary

## Commands

```text
webhooklab init [directory]
webhooklab validate [patterns...]
webhooklab plan <scenario> [--seed <seed>] [--json]
webhooklab run [patterns...]
webhooklab providers
```

`init` creates a minimal config and example scenario only in an empty target or with explicit confirmation. It never creates secrets.

`validate` loads configuration and scenarios, validates schemas and secret references, compiles plans, and sends no HTTP.

`plan` prints the sanitized deterministic delivery schedule. It never sends HTTP and never prints signature values or bodies by default.

`run` executes one or more scenarios. Default patterns are `**/*.webhook.{ts,js,mts,mjs}` excluding `node_modules`, build output, and hidden directories.

`providers` lists built-in provider IDs and capabilities without accessing the network.

## Run options

```text
-c, --config <path>          Config path (default: discovery)
    --seed <seed>            Override scenario seed
    --reporter <name>        terminal | json (default: terminal)
    --output <path>          Required for JSON unless stdout is selected
    --stdout                 Write machine report to stdout
    --allow-remote           Permit a non-loopback target
    --concurrency <count>    Max scenarios in flight (default: 1)
    --bail                   Stop scheduling after first failed scenario
    --no-color               Disable ANSI color
    --quiet                  Print only failures and summary
```

Scenario-level concurrency is part of the compiled plan and is not changed by CLI `--concurrency`, which controls how many scenarios may execute at once. Initial implementation may keep scenario concurrency fixed at one and reserve the option until isolation tests prove safe.

Config discovery walks from the current directory for `webhooklab.config.ts`, `.mts`, `.js`, or `.mjs` and stops at the first workspace root. More than one matching file in the same directory is an error.

## Output streams

- Human progress and summaries go to stderr when a JSON report uses stdout; otherwise terminal output uses stdout.
- Machine output is a single valid JSON document with `schemaVersion: 1` and deterministic key ordering.
- Stack traces appear only with `DEBUG=webhooklab`; they still pass through error normalization and redaction.
- Request bodies and sensitive headers are absent by default.
- Terminal output prints the resolved seed and a rerun command for every failure.

Example:

```text
FAIL invoice is fulfilled exactly once (seed: invoice-once-v1)
  state:orders fulfillmentJobs
  expected 1, received 2
  5 deliveries: 5 responses, 0 timeouts, 2 assertions (1 failed)

Rerun: pnpm webhooklab run test/invoice.webhook.ts --seed invoice-once-v1
```

## Exit codes

| Code | Meaning |
| ---: | --- |
| 0 | All scenarios passed, or validation/plan command succeeded |
| 1 | One or more test assertions failed |
| 2 | CLI usage or configuration error |
| 3 | Execution error: target unavailable, adapter/reporter failure, or internal error |
| 130 | Interrupted by SIGINT |

Individual network outcomes expected by a scenario do not cause exit 3. An unhandled infrastructure failure that prevents meaningful scenario evaluation does.

## Safety behavior

- Loopback hosts (`localhost`, `127.0.0.0/8`, and `::1`) are allowed by default; all others require explicit opt-in.
- Phase 1 never follows redirects: the SDK rejects `followRedirects: true`, and native Fetch records a 3xx response without following or retrying it. Any later CLI redirect option requires a separate contract and per-hop target checks before it is implemented.
- Secret options name environment variables; no option accepts a literal signing secret.
- The CLI never phones home, checks for updates, or emits telemetry.
- Report files are created without overwriting an existing file unless `--force` is explicitly supplied.

## Commander composition

The CLI adapter maps Commander-parsed values into SDK inputs, invokes one SDK operation, sanitizes its result, and maps the typed result to an exit code. Commands contain no provider logic, HTTP behavior, or assertion evaluation. Tests construct the Commander program through an exported internal factory and do not call `process.exit`.
