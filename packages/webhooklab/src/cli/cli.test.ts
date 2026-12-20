import { createServer, type Server } from "node:http";
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const workspace = resolve(process.cwd());
const binary = resolve(workspace, "packages/webhooklab/dist/cli/main.js");
const sdkUrl = pathToFileURL(resolve(workspace, "packages/webhooklab/dist/index.js")).href;
const tempDirectories: string[] = [];
const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolveClose) => {
    server.closeAllConnections();
    server.close(() => resolveClose());
  })));
  await Promise.all(tempDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

async function temporaryProject(): Promise<string> {
  const directory = await mkdtemp(resolve(tmpdir(), "webhooklab-cli-"));
  tempDirectories.push(directory);
  return directory;
}

interface CliResult { readonly code: number | null; readonly signal: NodeJS.Signals | null; readonly stdout: string; readonly stderr: string }

function cli(cwd: string, args: readonly string[], env: NodeJS.ProcessEnv = {}): { child: ReturnType<typeof spawn>; result: Promise<CliResult> } {
  const child = spawn(process.execPath, [binary, ...args], { cwd, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
  child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
  const result = new Promise<CliResult>((resolveResult, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => resolveResult({ code, signal, stdout: Buffer.concat(stdout).toString("utf8"), stderr: Buffer.concat(stderr).toString("utf8") }));
  });
  return { child, result };
}

async function listen(handler: (request: import("node:http").IncomingMessage, response: import("node:http").ServerResponse) => void): Promise<{ readonly baseUrl: string; readonly server: Server }> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("test server failed to bind");
  return { baseUrl: `http://127.0.0.1:${address.port}`, server };
}

interface App { readonly baseUrl: string; readonly requests: () => number; readonly effects: () => number; readonly peakInFlight: () => number; readonly setHanging: (value: boolean) => void; readonly setResponseDelay: (value: number) => void }

async function localApp(): Promise<App> {
  let requests = 0;
  let effects = 0;
  let inFlight = 0;
  let peak = 0;
  let hanging = false;
  let responseDelay = 0;
  const listener = await listen((request, response) => {
    if (request.method === "GET" && request.url === "/state") {
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ effects }));
      return;
    }
    if (request.method !== "POST") { response.writeHead(404).end(); return; }
    requests += 1;
    effects += 1;
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    if (hanging) return;
    const finish = (): void => { inFlight -= 1; response.writeHead(200).end("ok"); };
    if (responseDelay > 0) setTimeout(finish, responseDelay);
    else finish();
  });
  return {
    baseUrl: listener.baseUrl,
    requests: () => requests,
    effects: () => effects,
    peakInFlight: () => peak,
    setHanging(value) { hanging = value; },
    setResponseDelay(value) { responseDelay = value; },
  };
}

async function writeProject(root: string, baseUrl: string, options: { readonly secretEnv?: string; readonly state?: boolean; readonly disposeMarker?: string } = {}): Promise<void> {
  const secretCode = options.secretEnv === undefined ? "undefined" : `process.env[${JSON.stringify(options.secretEnv)}]`;
  const state = options.state === true
    ? `state: { app: { name: "app", async read() { const response = await fetch(${JSON.stringify(`${baseUrl}/state`)}); if (!response.ok) throw new Error("state unavailable"); return await response.json(); }${options.disposeMarker === undefined ? "" : `, dispose() { appendFileSync(${JSON.stringify(options.disposeMarker)}, "disposed\\n"); }`} } },`
    : "";
  const config = `${options.disposeMarker === undefined ? "" : "import { appendFileSync } from 'node:fs';\n"}import { customProvider, defineConfig } from ${JSON.stringify(sdkUrl)};\nconst secret = ${secretCode};\nexport default defineConfig({ target: { baseUrl: ${JSON.stringify(baseUrl)} }, providers: { custom: customProvider({ id: "custom", ...(secret === undefined ? {} : { hmac: { secret, header: "x-signature", prefix: "sha256=" } }) }) }, ${state} });\n`;
  await writeFile(resolve(root, "webhooklab.config.mjs"), config);
}

function scenarioSource(input: { readonly name?: string; readonly id?: string; readonly assertion?: string; readonly count?: number } = {}): string {
  const name = input.name ?? "CLI integration";
  const id = input.id ?? "evt_cli";
  const count = input.count ?? 1;
  const assertions = input.assertion === undefined ? "" : `assertions: [expectState("app", (state, check) => check.equal(state.effects, 1, ${JSON.stringify(input.assertion)}))],`;
  return `import { defineScenario, expectState } from ${JSON.stringify(sdkUrl)};\nexport default defineScenario({ name: ${JSON.stringify(name)}, seed: "cli-fixed-seed", deliveries: [{ kind: "duplicate", provider: "custom", event: { id: ${JSON.stringify(id)}, type: "test", data: { message: "payload-canary" } }, count: ${count}, concurrency: ${count} }], ${assertions} });\n`;
}

describe("spawned webhooklab CLI", () => {
  it("lists providers, prints help, and maps invalid usage to documented exit codes", async () => {
    const root = await temporaryProject();
    const packageJson = JSON.parse(await readFile(resolve(workspace, "packages/webhooklab/package.json"), "utf8")) as { version: string };
    const version = cli(root, ["--version"]);
    const versionResult = await version.result;
    expect(versionResult.code).toBe(0);
    expect(versionResult.stdout.trim()).toBe(packageJson.version);
    expect(versionResult.stderr).toBe("");

    const providers = cli(root, ["providers"]);
    const providersResult = await providers.result;
    expect(providersResult.code).toBe(0);
    expect(providersResult.stdout).toContain("stripe");
    expect(providersResult.stderr).toBe("");

    const help = cli(root, ["--help"]);
    const helpResult = await help.result;
    expect(helpResult.code).toBe(0);
    expect(helpResult.stdout).toContain("validate");

    const invalid = cli(root, ["run", "--concurrency", "0"]);
    const invalidResult = await invalid.result;
    expect(invalidResult.code).toBe(2);
    expect(invalidResult.stderr).toContain("Invalid command usage");
    const secretToken = "unknown-command-secret-canary";
    const unknown = cli(root, [secretToken]);
    const unknownResult = await unknown.result;
    expect(unknownResult.code).toBe(2);
    expect(unknownResult.stderr).not.toContain(secretToken);
  });

  it("counts a retried delivery once using its final outcome", async () => {
    const root = await temporaryProject();
    let requests = 0;
    const app = await listen((_request, response) => {
      requests += 1;
      response.writeHead(requests === 1 ? 500 : 200).end();
    });
    await writeProject(root, app.baseUrl);
    await writeFile(resolve(root, "retry.webhook.mjs"), `import { defineScenario } from ${JSON.stringify(sdkUrl)};
export default defineScenario({
  name: "retry summary",
  deliveries: [{
    kind: "single",
    provider: "custom",
    event: { id: "evt_retry", type: "test", data: null },
    retry: { maxAttempts: 2, delaysMs: [0], on: ["status_5xx"] }
  }]
});
`);
    const result = await cli(root, ["run", "retry.webhook.mjs"]).result;
    expect(result.code).toBe(0);
    expect(requests).toBe(2);
    expect(result.stdout).toContain("1 deliveries: 1 responses, 0 timeouts, 0 network errors, 0 aborted");
  });

  it("initializes only into empty directories and replaces only generated files with --force", async () => {
    const root = await temporaryProject();
    const initialized = cli(root, ["init", "starter project"]);
    expect((await initialized.result).code).toBe(0);
    const configPath = resolve(root, "starter project", "webhooklab.config.mjs");
    const before = await readFile(configPath, "utf8");
    const second = cli(root, ["init", "starter project"]);
    expect((await second.result).code).toBe(2);
    expect(await readFile(configPath, "utf8")).toBe(before);
    await writeFile(resolve(root, "starter project", "notes.txt"), "preserve me");
    const forced = cli(root, ["init", "starter project", "--force"]);
    expect((await forced.result).code).toBe(0);
    expect(await readFile(resolve(root, "starter project", "notes.txt"), "utf8")).toBe("preserve me");
    expect(await readFile(resolve(root, "starter project", "examples", "duplicate-once.webhook.mjs"), "utf8")).toContain("replace with your webhook scenario");
  });

  it("discovers config, expands globs deterministically, validates offline, and prints a sanitized plan", async () => {
    const root = await temporaryProject();
    const app = await localApp();
    await writeProject(root, app.baseUrl);
    await writeFile(resolve(root, "a.webhook.mjs"), scenarioSource({ id: "evt_a", name: "scenario alpha" }));
    await writeFile(resolve(root, "b.webhook.mjs"), scenarioSource({ id: "evt_b", name: "scenario beta" }));
    await mkdirHidden(root);
    const nested = resolve(root, "nested");
    await mkdir(nested);
    const validate = cli(nested, ["validate", "../**/*.webhook.{mjs,js}"]);
    const validated = await validate.result;
    expect(validated.code).toBe(0);
    expect(validated.stdout).toContain("Validated 2 scenarios");
    expect(validated.stdout.indexOf("scenario alpha")).toBeLessThan(validated.stdout.indexOf("scenario beta"));
    expect(app.requests()).toBe(0);

    const plan = cli(root, ["plan", "a.webhook.mjs", "--config", "webhooklab.config.mjs", "--json", "--seed", "plan-override"]);
    const planned = await plan.result;
    expect(planned.code).toBe(0);
    const json = JSON.parse(planned.stdout) as { seed: string; deliveries: Array<{ eventId: string }> };
    expect(json.seed).toBe("plan-override");
    expect(json.deliveries[0]?.eventId).toBe("evt_a");
    expect(planned.stdout).not.toContain("payload-canary");
    expect(app.requests()).toBe(0);
  });

  it("requires explicit remote opt-in and supports bounded scenario concurrency and bail", async () => {
    const remoteRoot = await temporaryProject();
    await writeFile(resolve(remoteRoot, "webhooklab.config.mjs"), `import { customProvider, defineConfig } from ${JSON.stringify(sdkUrl)};\nexport default defineConfig({ target: { baseUrl: "http://example.com" }, providers: { custom: customProvider({ id: "custom" }) } });\n`);
    await writeFile(resolve(remoteRoot, "remote.webhook.mjs"), scenarioSource());
    const denied = cli(remoteRoot, ["validate", "remote.webhook.mjs"]);
    expect((await denied.result).code).toBe(2);
    const allowed = cli(remoteRoot, ["validate", "remote.webhook.mjs", "--allow-remote"]);
    const allowedResult = await allowed.result;
    expect(allowedResult.stderr).toBe("");
    expect(allowedResult.code).toBe(0);

    const root = await temporaryProject();
    const app = await localApp();
    app.setResponseDelay(100);
    await writeProject(root, app.baseUrl, { state: true });
    await writeFile(resolve(root, "one.webhook.mjs"), scenarioSource({ assertion: "first scenario failure" }));
    await writeFile(resolve(root, "two.webhook.mjs"), scenarioSource({ id: "evt_two" }));
    const bounded = cli(root, ["run", "one.webhook.mjs", "two.webhook.mjs", "--concurrency", "2", "--quiet"]);
    const boundedResult = await bounded.result;
    expect(boundedResult.code).toBe(1);
    expect(boundedResult.stdout).toContain("Summary: 1 passed, 1 failed, 0 errors");
    expect(boundedResult.stdout).toContain("FAIL");
    expect(boundedResult.stdout).not.toContain("PASS");
    expect(app.peakInFlight()).toBe(2);

    app.setHanging(false);
    const bailRoot = await temporaryProject();
    const bailApp = await localApp();
    await writeProject(bailRoot, bailApp.baseUrl, { state: true });
    await writeFile(resolve(bailRoot, "a-failing.webhook.mjs"), scenarioSource({ count: 2, assertion: "bail after failure" }));
    await writeFile(resolve(bailRoot, "b-skipped.webhook.mjs"), scenarioSource({ id: "evt_skipped" }));
    const bail = cli(bailRoot, ["run", "**/*.webhook.mjs", "--bail", "--no-color"]);
    const bailResult = await bail.result;
    expect(bailResult.code).toBe(1);
    expect(bailApp.requests()).toBe(2);
    expect(bailResult.stdout).toContain("Summary: 0 passed, 1 failed, 0 errors");
  });

  it("runs real loopback scenarios and detects duplicate side effects when every response succeeds", async () => {
    const root = await temporaryProject();
    const app = await localApp();
    await writeProject(root, app.baseUrl, { state: true });
    const configName = "webhooklab config's.mjs";
    const scenarioName = "exactly-once's scenario.webhook.mjs";
    await rename(resolve(root, "webhooklab.config.mjs"), resolve(root, configName));
    await writeFile(resolve(root, scenarioName), scenarioSource({ count: 5, assertion: "exactly once" }));
    const run = cli(root, ["run", scenarioName, "-c", configName, "--seed", "repro seed", "--no-color"]);
    const result = await run.result;
    expect(result.code).toBe(1);
    expect(result.stdout).toContain("5 deliveries: 5 responses");
    expect(result.stdout).toContain("expected 1, received 5");
    const rerunFragment = process.platform === "win32"
      ? "--config 'webhooklab config''s.mjs' --seed 'repro seed' -- 'exactly-once''s scenario.webhook.mjs'"
      : `--config 'webhooklab config'"'"'s.mjs' --seed 'repro seed' -- 'exactly-once'"'"'s scenario.webhook.mjs'`;
    expect(result.stdout).toContain(rerunFragment);
    const terminalCore = result.stdout.split("\n").filter((line) => !line.startsWith("Rerun:")).join("\n");
    expect(terminalCore).toMatchInlineSnapshot(`
      "FAIL CLI integration (seed: repro seed)
        state:app: exactly once: expected 1, received 5
        5 deliveries: 5 responses, 0 timeouts, 0 network errors, 0 aborted, 1 assertions (1 failed)

      Summary: 0 passed, 1 failed, 0 errors
      "
    `);
    expect(app.requests()).toBe(5);
    expect(app.effects()).toBe(5);
  });

  it("emits one schema-shaped JSON document to stdout and keeps human output on stderr", async () => {
    const root = await temporaryProject();
    const app = await localApp();
    await writeProject(root, app.baseUrl);
    await writeFile(resolve(root, "one.webhook.mjs"), scenarioSource());
    const run = cli(root, ["run", "one.webhook.mjs", "--reporter", "json", "--stdout"]);
    const result = await run.result;
    expect(result.code).toBe(0);
    expect(result.stderr).toContain("Summary:");
    expect(result.stdout).not.toContain("PASS");
    const report = JSON.parse(result.stdout) as { schemaVersion: number; status: string; scenarios: Array<{ status: string; seed: string; attempts: unknown[] }> };
    expect(report.schemaVersion).toBe(1);
    expect(report.status).toBe("passed");
    expect(report.scenarios[0]?.status).toBe("passed");
    expect(report.scenarios[0]?.seed).toBe("cli-fixed-seed");
    expect(report.scenarios[0]?.attempts).toHaveLength(1);
    const checkedSchema = JSON.parse(await readFile(resolve(workspace, "packages/webhooklab/schemas/report-v1.schema.json"), "utf8")) as { properties: { schemaVersion: { const: number }; scenarios: unknown } };
    expect(checkedSchema.properties.schemaVersion.const).toBe(report.schemaVersion);
    expect(checkedSchema.properties.scenarios).toBeDefined();
    validateJsonSchema(report, checkedSchema);
  });

  it("writes reports atomically with restrictive permissions and refuses overwrite without --force", async () => {
    const root = await temporaryProject();
    const app = await localApp();
    await writeProject(root, app.baseUrl);
    await writeFile(resolve(root, "scenario.webhook.mjs"), scenarioSource());
    const outputPath = resolve(root, "reports", "run.json");
    const args = ["run", "scenario.webhook.mjs", "--reporter", "json", "--output", outputPath];
    const first = cli(root, args);
    expect((await first.result).code).toBe(0);
    const original = await readFile(outputPath, "utf8");
    const mode = (await stat(outputPath)).mode & 0o777;
    if (process.platform !== "win32") expect(mode).toBe(0o600);
    const second = cli(root, args);
    const rejected = await second.result;
    expect(rejected.code).toBe(3);
    expect(rejected.stderr).toContain("already exists");
    expect(await readFile(outputPath, "utf8")).toBe(original);
    expect(rejected.stdout).toBe("");
    expect(rejected.stderr).toContain("already exists");
    const forced = cli(root, [...args, "--force"]);
    expect((await forced.result).code).toBe(0);
    expect((await readdir(resolve(root, "reports"))).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("redacts raw and encoded secret canaries from terminal, JSON, debug, and reporter errors", async () => {
    const root = await temporaryProject();
    const app = await localApp();
    const secret = "cli-output-canary/+ secret";
    await writeProject(root, app.baseUrl, { secretEnv: "WEBHOOKLAB_TEST_SECRET", state: true });
    await writeFile(resolve(root, "canary.webhook.mjs"), scenarioSource({ name: secret, id: secret, assertion: secret, count: 5 }));
    const env = { WEBHOOKLAB_TEST_SECRET: secret };
    const terminal = cli(root, ["run", "canary.webhook.mjs", "--no-color"], env);
    const terminalResult = await terminal.result;
    expect(terminalResult.code).toBe(1);
    const json = cli(root, ["run", "canary.webhook.mjs", "--reporter", "json", "--stdout"], env);
    const jsonResult = await json.result;
    expect(jsonResult.code).toBe(1);
    const encodings = [secret, Buffer.from(secret).toString("hex"), Buffer.from(secret).toString("base64"), encodeURIComponent(secret)];
    for (const output of [terminalResult.stdout, jsonResult.stdout, jsonResult.stderr]) {
      for (const candidate of encodings) expect(output).not.toContain(candidate);
    }

    await writeFile(resolve(root, "error.webhook.mjs"), scenarioSource({ assertion: "safe assertion" }));
    await writeFile(resolve(root, "webhooklab.config.mjs"), `import { customProvider, defineConfig } from ${JSON.stringify(sdkUrl)};\nconst secret = process.env.WEBHOOKLAB_TEST_SECRET;\nexport default defineConfig({ target: { baseUrl: ${JSON.stringify(app.baseUrl)} }, providers: { custom: customProvider({ id: "custom", hmac: { secret, header: "x-signature" } }) }, state: { app: { name: "app", async read() { throw new Error(secret); } } } });\n`);
    const debug = cli(root, ["run", "error.webhook.mjs", "--no-color"], { ...env, DEBUG: "webhooklab" });
    const debugResult = await debug.result;
    expect(debugResult.code).toBe(3);
    expect(debugResult.stdout + debugResult.stderr).not.toContain(secret);

    const debugJson = cli(root, ["run", "error.webhook.mjs", "--reporter", "json", "--stdout"], { ...env, DEBUG: "webhooklab" });
    const debugJsonResult = await debugJson.result;
    expect(debugJsonResult.code).toBe(3);
    const errorReport = JSON.parse(debugJsonResult.stdout) as { status: string; scenarios: Array<{ error?: { message: string } }> };
    expect(errorReport.status).toBe("error");
    expect(errorReport.scenarios[0]?.error?.message).toBe("State assertion execution failed");
    expect(debugJsonResult.stdout + debugJsonResult.stderr).not.toContain(secret);

    const reportPath = resolve(root, "blocked.json");
    await writeFile(reportPath, "existing");
    const reporter = cli(root, ["run", "canary.webhook.mjs", "--reporter", "json", "--output", reportPath], env);
    const reporterResult = await reporter.result;
    expect(reporterResult.code).toBe(3);
    expect(reporterResult.stdout + reporterResult.stderr).not.toContain(secret);
  });

  it("handles SIGINT by aborting fetch, disposing once, returning 130, and writing no partial JSON", async () => {
    const root = await temporaryProject();
    const app = await localApp();
    app.setHanging(true);
    const marker = resolve(root, "disposed.txt");
    const signalMarker = resolve(root, "send-sigint");
    const signalModule = resolve(root, "signal-child.mjs");
    // Emit the Node SIGINT event inside the child. Windows CI cannot send POSIX
    // console signals to a spawned process, but this exercises the real handler.
    await writeFile(signalModule, `import { existsSync } from "node:fs";\nconst timer = setInterval(() => { if (existsSync(process.env.WEBHOOKLAB_SIGNAL_MARKER ?? "")) { clearInterval(timer); process.emit("SIGINT"); } }, 10);\n`);
    await writeProject(root, app.baseUrl, { secretEnv: "WEBHOOKLAB_TEST_SECRET", state: true, disposeMarker: marker });
    await writeFile(resolve(root, "hang.webhook.mjs"), `import { defineScenario } from ${JSON.stringify(sdkUrl)};\nexport default defineScenario({ name: "interrupt", deliveries: [{ kind: "single", provider: "custom", event: { id: "evt_hang", type: "test", data: null }, timeoutMs: 60000 }] });\n`);
    const output = resolve(root, "partial.json");
    const nodeOptions = [process.env.NODE_OPTIONS, `--import=${pathToFileURL(signalModule).href}`].filter((value): value is string => value !== undefined && value.length > 0).join(" ");
    const run = cli(root, ["run", "hang.webhook.mjs", "--reporter", "json", "--output", output], { WEBHOOKLAB_TEST_SECRET: "interrupt-test-secret", WEBHOOKLAB_SIGNAL_MARKER: signalMarker, NODE_OPTIONS: nodeOptions });
    const deadline = Date.now() + 5_000;
    while (app.requests() === 0 && Date.now() < deadline) await new Promise((resolveWait) => setTimeout(resolveWait, 10));
    expect(app.requests()).toBe(1);
    await writeFile(signalMarker, "interrupt");
    const result = await run.result;
    expect(result.code).toBe(130);
    expect(result.stdout).toBe("");
    expect(await readFile(marker, "utf8")).toBe("disposed\n");
    await expect(stat(output)).rejects.toMatchObject({ code: "ENOENT" });
  }, 15_000);

  it("keeps JSON report content stable apart from documented run metadata", async () => {
    const root = await temporaryProject();
    const app = await localApp();
    await writeProject(root, app.baseUrl);
    await writeFile(resolve(root, "stable.webhook.mjs"), scenarioSource());
    const first = cli(root, ["run", "stable.webhook.mjs", "--reporter", "json", "--stdout"]);
    const firstResult = await first.result;
    const second = cli(root, ["run", "stable.webhook.mjs", "--reporter", "json", "--stdout"]);
    const secondResult = await second.result;
    expect(firstResult.code).toBe(0);
    expect(secondResult.code).toBe(0);
    expect(normalizeReport(firstResult.stdout)).toEqual(normalizeReport(secondResult.stdout));
    expect(firstResult.stderr).toContain("Summary: 1 passed");
    expect(normalizeReport(firstResult.stdout)).toMatchInlineSnapshot(`
      {
        "scenarios": [
          {
            "assertions": [],
            "attempts": [
              {
                "ambiguous": false,
                "attempt": 1,
                "deliveryIndex": 0,
                "eventId": "evt_cli",
                "headers": {
                  "content-type": "application/json",
                  "x-event-id": "evt_cli",
                },
                "outcome": "response",
                "status": 200,
              },
            ],
            "deliveries": 1,
            "scenario": "CLI integration",
            "seed": "cli-fixed-seed",
            "source": "stable.webhook.mjs",
            "status": "passed",
          },
        ],
        "schemaVersion": 1,
        "status": "passed",
      }
    `);
  });
});

async function mkdirHidden(root: string): Promise<void> {
  await mkdir(resolve(root, ".hidden"), { recursive: true });
  await writeFile(resolve(root, ".hidden", "ignored.webhook.mjs"), scenarioSource());
}

interface JsonSchemaNode {
  readonly type?: string;
  readonly const?: unknown;
  readonly enum?: readonly unknown[];
  readonly required?: readonly string[];
  readonly additionalProperties?: boolean | JsonSchemaNode;
  readonly properties?: Readonly<Record<string, JsonSchemaNode>>;
  readonly items?: JsonSchemaNode;
  readonly minimum?: number;
  readonly format?: string;
}

function validateJsonSchema(value: unknown, schema: JsonSchemaNode, path = "$"): void {
  if (schema.const !== undefined) expect(value, path).toBe(schema.const);
  if (schema.enum !== undefined) expect(schema.enum, path).toContain(value);
  if (schema.type === "object") {
    expect(value, path).not.toBeNull();
    expect(typeof value, path).toBe("object");
    expect(Array.isArray(value), path).toBe(false);
    const object = value as Record<string, unknown>;
    for (const key of schema.required ?? []) expect(Object.hasOwn(object, key), `${path}.${key}`).toBe(true);
    for (const [key, entry] of Object.entries(object)) {
      const property = schema.properties?.[key];
      if (property === undefined) {
        if (schema.additionalProperties === false) throw new Error(`${path}.${key} is an additional property`);
        if (typeof schema.additionalProperties === "object") validateJsonSchema(entry, schema.additionalProperties, `${path}.${key}`);
      } else validateJsonSchema(entry, property, `${path}.${key}`);
    }
  } else if (schema.type === "array") {
    expect(Array.isArray(value), path).toBe(true);
    if (Array.isArray(value) && schema.items !== undefined) value.forEach((entry, index) => validateJsonSchema(entry, schema.items as JsonSchemaNode, `${path}[${index}]`));
  } else if (schema.type === "string") {
    expect(typeof value, path).toBe("string");
    if (schema.format === "date-time" && typeof value === "string") expect(Number.isNaN(Date.parse(value)), path).toBe(false);
  } else if (schema.type === "integer") {
    expect(Number.isInteger(value), path).toBe(true);
    if (typeof value === "number" && schema.minimum !== undefined) expect(value, path).toBeGreaterThanOrEqual(schema.minimum);
  } else if (schema.type === "number") expect(typeof value, path).toBe("number");
  else if (schema.type === "boolean") expect(typeof value, path).toBe("boolean");
}

function normalizeReport(source: string): unknown {
  const report = JSON.parse(source) as { scenarios: Array<Record<string, unknown>> };
  for (const scenario of report.scenarios) {
    delete scenario.runId;
    delete scenario.startedAt;
    delete scenario.durationMs;
    const attempts = scenario.attempts;
    if (Array.isArray(attempts)) for (const attempt of attempts) {
      if (attempt !== null && typeof attempt === "object") delete (attempt as Record<string, unknown>).durationMs;
    }
  }
  return report;
}

describe("phase 3 review regressions", () => {
  it("initializes into a non-empty project and refuses without writing when either generated file exists", async () => {
    const root = await temporaryProject();
    await writeFile(resolve(root, "package.json"), "{}\n");
    const initialized = await cli(root, ["init"]).result;
    expect(initialized.code).toBe(0);
    expect(await readFile(resolve(root, "webhooklab.config.mjs"), "utf8")).toContain("customProvider");

    const conflicted = await temporaryProject();
    await mkdir(resolve(conflicted, "examples"), { recursive: true });
    await writeFile(resolve(conflicted, "examples", "duplicate-once.webhook.mjs"), "keep me");
    const refused = await cli(conflicted, ["init"]).result;
    expect(refused.code).toBe(2);
    await expect(stat(resolve(conflicted, "webhooklab.config.mjs"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(resolve(conflicted, "examples", "duplicate-once.webhook.mjs"), "utf8")).toBe("keep me");
  });

  it("maps a null secretRegistry to a configuration error with exit 2", async () => {
    const root = await temporaryProject();
    await writeFile(resolve(root, "webhooklab.config.mjs"), `import { customProvider } from ${JSON.stringify(sdkUrl)};\nexport default { target: { baseUrl: "http://127.0.0.1:1" }, providers: { custom: customProvider({ id: "custom" }) }, secretRegistry: null };\n`);
    await writeFile(resolve(root, "s.webhook.mjs"), scenarioSource());
    const result = await cli(root, ["validate", "s.webhook.mjs"]).result;
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("Secret registry");
  });

  it("runs the documented duplicate-once example and catches five concurrent duplicate side effects", async () => {
    const probe = await listen((_request, response) => response.end());
    const port = (probe.server.address() as { port: number }).port;
    await new Promise<void>((resolveClose) => { probe.server.closeAllConnections(); probe.server.close(() => resolveClose()); });
    servers.splice(servers.indexOf(probe.server), 1);
    const env = { WEBHOOKLAB_EXAMPLE_SECRET: "example-test-secret-not-real", WEBHOOKLAB_EXAMPLE_PORT: String(port) };
    const app = spawn(process.execPath, [resolve(workspace, "examples/duplicate-once/app.mjs")], { env: { ...process.env, ...env }, stdio: "ignore" });
    try {
      const deadline = Date.now() + 5_000;
      let ready = false;
      while (!ready && Date.now() < deadline) {
        ready = await fetch(`http://127.0.0.1:${port}/__state`).then((response) => response.ok, () => false);
        if (!ready) await new Promise((resolveWait) => setTimeout(resolveWait, 25));
      }
      expect(ready).toBe(true);
      const result = await cli(workspace, ["run", "examples/duplicate-once/duplicate-once.webhook.mjs", "-c", "examples/duplicate-once/webhooklab.config.mjs", "--no-color"], env).result;
      expect(result.code).toBe(1);
      expect(result.stdout).toContain("5 deliveries: 5 responses");
      expect(result.stdout).toContain("duplicate side effects: expected 1, received 5");
      expect(result.stdout).toContain("--seed 'invoice-once-v1'");
      expect(result.stdout + result.stderr).not.toContain(env.WEBHOOKLAB_EXAMPLE_SECRET);
    } finally {
      app.kill();
    }
  }, 15_000);
});
