# CLI Specification

Status: stable v1.0.0 CLI contract for the `webhooklab` binary; implementation and cross-platform verification are tracked in `ROADMAP.md`.

## Commands

```text
webhooklab init [directory] [--force]
webhooklab validate [patterns...]
webhooklab plan <scenario> [--seed <seed>] [--json]
webhooklab run [patterns...]
webhooklab providers
```

`init` creates `webhooklab.config.mjs` and `examples/duplicate-once.webhook.mjs`. A new or empty directory is accepted. If either generated file already exists, the command fails without changing it unless `--force` is given; with `--force`, it replaces only those two named files. It never creates or prints a secret.

`validate` discovers/loads configuration and matching scenarios, validates schemas and provider references, compiles each plan, and sends no HTTP. It prints one sanitized validation line per scenario and a summary.

`plan` loads exactly one scenario and its config and prints the deterministic plan. `--json` prints only sanitized schedule fields (never payload data, request bodies, or signatures).

`run` executes matching scenarios. Default patterns are `**/*.webhook.{ts,js,mts,mjs}`. Traversal is deterministic and excludes hidden directories, `.git`, `node_modules`, `dist`, `coverage`, and symlinks. Explicit files and glob patterns may include spaces; paths are resolved relative to the working directory unless absolute.

`providers` lists built-in provider IDs and signature capabilities. It reads no config and makes no network calls.

## Options

```text
-c, --config <path>          Config module (default: discovery)
    --seed <seed>            Override the seed for each selected scenario
    --reporter <name>        terminal | json (default: terminal)
    --output <path>          JSON report destination (must not exist unless --force)
    --stdout                 Write the JSON report to stdout
    --allow-remote           Explicitly opt in to a non-loopback config target
    --concurrency <count>    Maximum scenarios in flight (default: 1, range 1..32)
    --bail                   Stop starting scenarios after the first failed/error result
    --no-color               Disable ANSI color
    --quiet                  Print failures and final summary only
    --force                  Allow replacing the selected report file; init may replace generated files
```

`--output` and `--stdout` require `--reporter json` and are mutually exclusive. JSON reports default to stdout when `--stdout` is set and otherwise require `--output`. `--force` affects only the explicitly selected report path or the two generated `init` files. Scenario-level concurrency remains part of the plan; CLI concurrency only bounds independent scenario runs.

Config discovery checks the current directory and ascends for `webhooklab.config.ts`, `.mts`, `.js`, or `.mjs`; multiple matches in one directory are an error. It stops at the first workspace root (`pnpm-workspace.yaml` or a `package.json` declaring workspaces). Explicit `--config` paths bypass discovery. Modules require a default export and are loaded as ESM; TypeScript config/scenario modules use the supported Node.js native type stripping runtime.

## Output streams

- Terminal reporter writes all progress, details, rerun commands, and summaries to stdout.
- JSON `--stdout` writes exactly one JSON document to stdout and sends human progress to stderr.
- JSON `--output` writes the report atomically to that path and sends the terminal summary to stdout.
- `validate`, `plan`, and `providers` write their one requested output to stdout; errors and usage text go to stderr.
- JSON report keys and arrays have stable ordering. Run IDs, `startedAt`, and scenario/attempt measured durations are intentionally volatile; deterministic scenario, seed, attempt outcomes and headers, assertions, and rerun arguments remain stable for the same local application behavior.
- Debug details are enabled only by `DEBUG=webhooklab`; they contain normalized, redacted errors and no arbitrary caught-object serialization.
- Request/response bodies, response headers, raw configuration, and sensitive request headers are excluded.

Terminal failures include the resolved seed and a shell-quoted, copyable rerun command:

```text
FAIL invoice is fulfilled exactly once (seed: invoice-once-v1)
  state:orders fulfillmentJobs
  expected 1, received 2
  5 deliveries: 5 responses, 0 timeouts, 2 assertions (1 failed)

Rerun: pnpm exec webhooklab run --config ./webhooklab.config.mjs --seed invoice-once-v1 -- examples/duplicate-once.webhook.mjs
```

Arguments are quoted for POSIX shells or PowerShell, according to the current platform.

## JSON report v1

The checked-in `packages/webhooklab/schemas/report-v1.schema.json` is the public schema. One complete report is buffered before output. Each scenario record contains only sanitized path/name/seed/status, duration, delivery and attempt counts, sanitized assertion results, optional typed error summary, and a rerun command when it failed. It never embeds config, provider objects, event data, raw attempts, or secrets. `status` is `passed`, `failed`, or `error`; a signal interruption produces exit 130 and emits/writes no partial JSON document.

Report files are written through a same-directory temporary file with restrictive permissions and an atomic finalization. The default finalization is exclusive and fails if the destination already exists. `--force` permits atomic replacement. Temporary files are cleaned on success, failure, and cancellation.

## Exit codes

| Code | Meaning |
| ---: | --- |
| 0 | All scenarios passed, or validate/plan/providers/init succeeded |
| 1 | One or more scenario assertions failed |
| 2 | CLI usage, configuration, module loading, or scenario validation error |
| 3 | Target/execution, adapter cleanup, report serialization/write, or internal error |
| 130 | Interrupted by SIGINT |

Expected scenario network outcomes do not cause exit 3. An unhandled execution fault that prevents meaningful assertion evaluation does.

## Cancellation and adapter cleanup

One process-wide abort controller receives SIGINT and is passed to every active `runScenario`. No further scenarios start after interruption. The runner aborts in-flight native Fetch calls, then disposes each unique state adapter once per run. The CLI waits for active runs to settle, returns 130, and suppresses final report output on interruption. Normal runs also rely on the SDK's exactly-once-per-run adapter disposal.

## Commander composition

The CLI adapter maps Commander values to SDK inputs. It owns discovery, safe glob expansion, stream selection, bounded scenario scheduling, report writing, and exit mapping; providers, HTTP behavior, and assertion evaluation remain in the SDK. The internal program factory accepts injected streams, cwd, and signal handling for tests. Spawned-binary tests verify actual stdout, stderr, exit status, filesystem effects, and SIGINT behavior.
