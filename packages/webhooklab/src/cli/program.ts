import { Command, CommanderError, InvalidArgumentError, Option } from "commander";
import { createRequire } from "node:module";
import type { Writable } from "node:stream";
import { lstat, mkdir } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { SecretRegistry } from "../core/secrets.js";
import { loadProject } from "../core/config.js";
import { compileScenario } from "../core/plan.js";
import { runScenario } from "../core/runner.js";
import { WebhookLabError, WebhookLabExecutionError, type RunResult, type ScenarioDefinition } from "../core/types.js";
import { discoverConfig, displayPath, expandScenarios, writeAtomicReport } from "./files.js";
import { formatTerminalReport, makeCliReport, redactReportValue, serializeCliReport, type ScenarioRunRecord } from "./report.js";

const packageVersion = (createRequire(import.meta.url)("../../package.json") as { version: string }).version;

export interface CliEnvironment {
  readonly cwd: string;
  readonly stdout: Writable;
  readonly stderr: Writable;
  readonly signal: AbortSignal;
  readonly platform: NodeJS.Platform;
  readonly env: NodeJS.ProcessEnv;
}

interface CommonOptions {
  config?: string;
  seed?: string;
  allowRemote?: boolean;
}

interface RunOptions extends CommonOptions {
  reporter: "terminal" | "json";
  output?: string;
  stdout?: boolean;
  concurrency: number;
  bail?: boolean;
  color?: boolean;
  quiet?: boolean;
  force?: boolean;
}

class CliFailure extends Error {
  constructor(readonly exitCode: 2 | 3, message: string) {
    super(message);
    this.name = "CliFailure";
  }
}

function write(stream: Writable, text: string): void {
  stream.write(text);
}

function parseConcurrency(value: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 32) throw new InvalidArgumentError("concurrency must be an integer from 1 to 32");
  return parsed;
}

function safeName(path: string, registry: SecretRegistry): string {
  return registry.redact(basename(path));
}

function shellQuote(value: string, platform: NodeJS.Platform): string {
  if (platform === "win32") return `'${value.replace(/'/g, "''")}'`;
  return `'${value.replace(/'/g, `'"'"'`)}'`;
}

function rerunCommand(source: string, configPath: string, seed: string | undefined, cwd: string, platform: NodeJS.Platform): string {
  const relativeSource = displayPath(source, cwd);
  const relativeConfig = displayPath(configPath, cwd);
  return `pnpm exec webhooklab run --config ${shellQuote(relativeConfig, platform)}${seed === undefined ? "" : ` --seed ${shellQuote(seed, platform)}`} -- ${shellQuote(relativeSource, platform)}`;
}

function normalizedError(error: unknown, registry?: SecretRegistry): { code: string; message: string; exitCode: 2 | 3 } {
  if (error instanceof WebhookLabError) return { code: error.code, message: registry?.redact(error.message) ?? error.message, exitCode: error.code.startsWith("REPORT_") ? 3 : 2 };
  if (error instanceof WebhookLabExecutionError) return { code: error.code, message: registry?.redact(error.message) ?? error.message, exitCode: 3 };
  if (error instanceof CliFailure) return { code: "CLI_ERROR", message: registry?.redact(error.message) ?? error.message, exitCode: error.exitCode };
  if (error instanceof CommanderError) return { code: "CLI_USAGE", message: "Invalid command usage; see --help", exitCode: 2 };
  return { code: "EXECUTION_FAILED", message: "WebhookLab command failed", exitCode: 3 };
}

function printError(error: unknown, env: CliEnvironment, registry?: SecretRegistry): 2 | 3 {
  const normalized = normalizedError(error, registry);
  write(env.stderr, `webhooklab: ${normalized.message}\n`);
  if (env.env.DEBUG === "webhooklab") {
    const stack = error instanceof WebhookLabError || error instanceof WebhookLabExecutionError ? error.stack : undefined;
    if (stack !== undefined) write(env.stderr, `${registry?.redact(stack) ?? stack}\n`);
  }
  return normalized.exitCode;
}

async function loadConfigAndScenario(configOption: string | undefined, scenarioPath: string, env: CliEnvironment, index: number, allowRemote: boolean): Promise<{ config: Awaited<ReturnType<typeof loadProject>>["config"]; scenario: ScenarioDefinition; configPath: string }> {
  const configPath = configOption === undefined ? await discoverConfig(env.cwd) : resolve(env.cwd, configOption);
  const loaded = await loadProject(configPath, resolve(env.cwd, scenarioPath), { allowRemote, cacheKey: `cli-${index}` });
  return { ...loaded, configPath };
}

function sanitizeStrings<T>(value: T, registry: SecretRegistry): T {
  return redactReportValue(value, (text) => registry.redact(text)) as T;
}

function recordFromResult(result: RunResult, source: string, scenarioName: string, rerun: string, registry: SecretRegistry): ScenarioRunRecord {
  const safe = sanitizeStrings(result, registry);
  return {
    source: registry.redact(source),
    scenario: registry.redact(scenarioName),
    seed: registry.redact(result.seed),
    status: result.status,
    durationMs: result.durationMs,
    deliveries: new Set(result.attempts.map((attempt) => attempt.deliveryIndex)).size,
    attempts: safe.attempts,
    assertions: safe.assertions,
    runId: safe.runId,
    startedAt: safe.startedAt,
    ...(result.status === "failed" ? { rerunCommand: registry.redact(rerun) } : {}),
  };
}

function recordFromError(source: string, scenarioPath: string, seed: string | undefined, error: unknown, rerun: string, cwd: string, registry: SecretRegistry): { record: ScenarioRunRecord; exitCode: 2 | 3 } {
  const normalized = normalizedError(error, registry);
  const scenario = safeName(scenarioPath, registry);
  return {
    record: {
      source: registry.redact(displayPath(source, cwd)),
      scenario,
      ...(seed === undefined ? {} : { seed: registry.redact(seed) }),
      status: "error",
      durationMs: 0,
      deliveries: 0,
      attempts: [],
      assertions: [],
      rerunCommand: registry.redact(rerun),
      error: { code: registry.redact(normalized.code), message: normalized.message },
    },
    exitCode: normalized.exitCode,
  };
}

async function runSelected(paths: readonly string[], options: RunOptions, env: CliEnvironment, configPath: string): Promise<{ records: ScenarioRunRecord[]; exitCode: number }> {
  const results: Array<ScenarioRunRecord | undefined> = new Array(paths.length);
  let cursor = 0;
  let stop = false;
  let exitCode = 0;
  const workers = Array.from({ length: Math.min(options.concurrency, paths.length) }, async () => {
    while (!env.signal.aborted && !stop) {
      const index = cursor++;
      if (index >= paths.length) return;
      const sourcePath = paths[index];
      if (sourcePath === undefined) return;
      let rerun = rerunCommand(sourcePath, configPath, options.seed, env.cwd, env.platform);
      let resolvedSeed = options.seed;
      let registry = new SecretRegistry();
      try {
        const loaded = await loadConfigAndScenario(options.config, displayPath(sourcePath, env.cwd), env, index, options.allowRemote === true);
        registry = loaded.config.secretRegistry ?? registry;
        const deliveryPlan = compileScenario(loaded.scenario, { ...(options.seed === undefined ? {} : { seed: options.seed }), ...(loaded.config.maxDeliveries === undefined ? {} : { maxDeliveries: loaded.config.maxDeliveries }), ...(loaded.config.target.defaultTimeoutMs === undefined ? {} : { defaultTimeoutMs: loaded.config.target.defaultTimeoutMs }) });
        resolvedSeed = deliveryPlan.seed;
        rerun = rerunCommand(sourcePath, configPath, deliveryPlan.seed, env.cwd, env.platform);
        const result = await runScenario(loaded.scenario, loaded.config, { ...(options.seed === undefined ? {} : { seed: options.seed }), signal: env.signal });
        rerun = rerunCommand(sourcePath, configPath, result.seed, env.cwd, env.platform);
        const record = recordFromResult(result, displayPath(sourcePath, env.cwd), loaded.scenario.name, rerun, registry);
        results[index] = record;
        if (record.status === "failed") {
          exitCode = Math.max(exitCode, 1);
          if (options.bail === true) stop = true;
        }
      } catch (error) {
        if (env.signal.aborted) return;
        const { record, exitCode: errorExit } = recordFromError(sourcePath, sourcePath, resolvedSeed, error, rerun, env.cwd, registry);
        results[index] = record;
        exitCode = Math.max(exitCode, errorExit);
        if (options.bail === true) stop = true;
      }
    }
  });
  await Promise.all(workers);
  return { records: results.filter((record): record is ScenarioRunRecord => record !== undefined), exitCode };
}

function sanitizedPlan(plan: ReturnType<typeof compileScenario>, registry: SecretRegistry): Record<string, unknown> {
  return {
    scenario: registry.redact(plan.scenario),
    seed: registry.redact(plan.seed),
    deliveries: plan.deliveries.map((delivery) => ({
      index: delivery.index,
      groupIndex: delivery.groupIndex,
      eventId: registry.redact(delivery.event.id),
      eventType: registry.redact(delivery.event.type),
      provider: registry.redact(delivery.provider),
      ...(delivery.path === undefined ? {} : { path: registry.redact(delivery.path) }),
      scheduledOffsetMs: delivery.scheduledOffsetMs,
      concurrency: delivery.concurrency,
      timeoutMs: delivery.timeoutMs,
      ...(delivery.retry === undefined ? {} : { retry: delivery.retry }),
      ...(delivery.signature === undefined ? {} : { signatureMutation: delivery.signature.kind }),
    })),
  };
}

function configureCommon(command: Command): Command {
  return command
    .option("-c, --config <path>", "config module path")
    .option("--seed <seed>", "override deterministic seed")
    .option("--allow-remote", "explicitly allow a non-loopback target");
}

/** Internal factory used by the binary and black-box tests. */
export function createProgram(env: CliEnvironment): Command {
  const program = new Command();
  program.name("webhooklab").description("Deterministic local webhook reliability testing").version(packageVersion);
  program.setOptionValue("webhooklabExitCode", 0);
  program.configureOutput({
    writeOut: (text) => write(env.stdout, text),
    writeErr: (text) => write(env.stderr, text),
    // Commander embeds user-supplied command/option tokens in usage errors. Keep them out of
    // stderr because an accidental literal secret could otherwise be echoed verbatim.
    outputError: () => undefined,
  });
  program.exitOverride();

  const init = program.command("init").description("Create a starter config and scenario").argument("[directory]").option("--force", "replace the generated config and scenario files");
  init.action(async (directory: string | undefined, options: { force?: boolean }) => {
    const root = resolve(env.cwd, directory ?? ".");
    const configPath = resolve(root, "webhooklab.config.mjs");
    const scenarioPath = resolve(root, "examples", "duplicate-once.webhook.mjs");
    await mkdir(root, { recursive: true });
    if (options.force !== true) {
      // Check both destinations first so a conflict on either one leaves the directory unchanged.
      for (const destination of [configPath, scenarioPath]) {
        const exists = await lstat(destination).then(() => true, (error: unknown) => !(error !== null && typeof error === "object" && "code" in error && error.code === "ENOENT"));
        if (exists) throw new CliFailure(2, "a generated init file already exists; use --force to replace generated files");
      }
    }
    const config = `import { customProvider } from "webhooklab";\n\nexport default {\n  target: { baseUrl: "http://127.0.0.1:3000" },\n  providers: { custom: customProvider({ id: "custom" }) },\n};\n`;
    const scenario = `export default {\n  name: "replace with your webhook scenario",\n  deliveries: [{ kind: "single", provider: "custom", event: { id: "evt_local", type: "example.event", data: {} } }],\n};\n`;
    await writeAtomicReport(configPath, config, options.force === true);
    await writeAtomicReport(scenarioPath, scenario, options.force === true);
    write(env.stdout, "Created starter config and scenario.\n");
  });

  const validate = configureCommon(program.command("validate").description("Validate configuration and scenarios").argument("[patterns...]"));
  validate.action(async (patterns: string[] | undefined, options: CommonOptions) => {
    const paths = await expandScenarios(patterns ?? [], env.cwd);
    const lines: string[] = [];
    for (const [index, path] of paths.entries()) {
      const loaded = await loadConfigAndScenario(options.config, displayPath(path, env.cwd), env, index, options.allowRemote === true);
      const plan = compileScenario(loaded.scenario, { ...(options.seed === undefined ? {} : { seed: options.seed }), ...(loaded.config.maxDeliveries === undefined ? {} : { maxDeliveries: loaded.config.maxDeliveries }), ...(loaded.config.target.defaultTimeoutMs === undefined ? {} : { defaultTimeoutMs: loaded.config.target.defaultTimeoutMs }) });
      const registry = loaded.config.secretRegistry ?? new SecretRegistry();
      lines.push(`valid ${registry.redact(loaded.scenario.name)} (${plan.deliveries.length} deliveries; seed ${registry.redact(plan.seed)})`);
    }
    lines.push(`Validated ${paths.length} scenario${paths.length === 1 ? "" : "s"}`);
    write(env.stdout, `${lines.join("\n")}\n`);
  });

  const plan = configureCommon(program.command("plan").description("Print a deterministic delivery plan").argument("<scenario>")).option("--json", "emit sanitized plan JSON");
  plan.action(async (scenarioPath: string, options: CommonOptions & { json?: boolean }) => {
    const loaded = await loadConfigAndScenario(options.config, scenarioPath, env, 0, options.allowRemote === true);
    const deliveryPlan = compileScenario(loaded.scenario, { ...(options.seed === undefined ? {} : { seed: options.seed }), ...(loaded.config.maxDeliveries === undefined ? {} : { maxDeliveries: loaded.config.maxDeliveries }), ...(loaded.config.target.defaultTimeoutMs === undefined ? {} : { defaultTimeoutMs: loaded.config.target.defaultTimeoutMs }) });
    const registry = loaded.config.secretRegistry ?? new SecretRegistry();
    const output = sanitizedPlan(deliveryPlan, registry);
    if (options.json === true) write(env.stdout, `${JSON.stringify(output, null, 2)}\n`);
    else {
      const lines = [`${String(output.scenario)} seed=${String(output.seed)} deliveries=${deliveryPlan.deliveries.length}`];
      for (const delivery of deliveryPlan.deliveries) lines.push(`  #${delivery.index} +${delivery.scheduledOffsetMs}ms ${registry.redact(delivery.event.id)} via ${registry.redact(delivery.provider)}`);
      write(env.stdout, `${lines.join("\n")}\n`);
    }
  });

  const run = configureCommon(program.command("run").description("Run matching webhook scenarios").argument("[patterns...]"));
  run.addOption(new Option("--reporter <name>", "report format").choices(["terminal", "json"]).default("terminal"));
  run.option("--output <path>", "write JSON report to a file")
    .option("--stdout", "write JSON report to stdout")
    .option("--concurrency <count>", "maximum independent scenarios in flight", parseConcurrency, 1)
    .option("--bail", "stop starting scenarios after the first failure")
    .option("--no-color", "disable terminal colors")
    .option("--quiet", "print only failures and the summary")
    .option("--force", "atomically replace the selected report file");
  run.action(async (patterns: string[] | undefined, options: RunOptions) => {
    if (options.reporter !== "json" && (options.output !== undefined || options.stdout === true || options.force === true)) throw new CliFailure(2, "--output, --stdout, and --force require --reporter json");
    if (options.reporter === "json" && options.force === true && options.output === undefined) throw new CliFailure(2, "--force requires --output");
    if (options.reporter === "json" && (options.stdout === true) === (options.output !== undefined)) throw new CliFailure(2, "JSON reports require exactly one of --stdout or --output");
    const paths = await expandScenarios(patterns ?? [], env.cwd);
    const configPath = options.config === undefined ? await discoverConfig(env.cwd) : resolve(env.cwd, options.config);
    const { records, exitCode } = await runSelected(paths, options, env, configPath);
    if (env.signal.aborted) return;
    const report = makeCliReport(records);
    if (options.reporter === "json") {
      const serialized = serializeCliReport(report);
      if (options.stdout === true) {
        write(env.stderr, formatTerminalReport(records, options.quiet === true, options.color !== false));
        write(env.stdout, serialized);
      } else {
        const outputPath = resolve(env.cwd, options.output ?? "");
        await writeAtomicReport(outputPath, serialized, options.force === true);
        write(env.stdout, formatTerminalReport(records, options.quiet === true, options.color !== false));
      }
    } else {
      write(env.stdout, formatTerminalReport(records, options.quiet === true, options.color !== false));
    }
    program.setOptionValue("webhooklabExitCode", exitCode);
  });

  program.command("providers").description("List built-in webhook providers").action(() => {
    write(env.stdout, "custom  unsigned, HMAC-SHA256, HMAC-SHA512\ngithub  HMAC-SHA256, delivery ID\nstripe  timestamped HMAC-SHA256\n");
  });
  return program;
}

/** Parse one CLI invocation without process.exit; the executable maps the result to process.exitCode. */
export async function executeCli(argv: readonly string[], env: CliEnvironment): Promise<number> {
  const program = createProgram(env);
  try {
    await program.parseAsync(["node", "webhooklab", ...argv]);
    return env.signal.aborted ? 130 : Number(program.opts().webhooklabExitCode ?? 0);
  } catch (error) {
    if (env.signal.aborted) return 130;
    if (error instanceof CommanderError && error.exitCode === 0) return 0;
    return printError(error, env);
  }
}
