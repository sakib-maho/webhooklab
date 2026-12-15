import { randomBytes } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { packageVersion } from "./validate-release-ref.mjs";

const root = resolve(import.meta.dirname, "..");
const packageDirectory = resolve(root, "packages/webhooklab");
const temporary = await mkdtemp(resolve(tmpdir(), "webhooklab-packed-consumer-"));
const consumer = resolve(temporary, "consumer");
const secret = randomBytes(32).toString("hex");
const npmExecPath = process.env.npm_execpath;

function inspectTarball(bytes) {
  const archive = gunzipSync(bytes);
  const entries = new Map();
  for (let offset = 0; offset + 512 <= archive.length;) {
    const header = archive.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const name = header.subarray(0, 100).toString("utf8").replace(/\0.*$/s, "");
    const prefix = header.subarray(345, 500).toString("utf8").replace(/\0.*$/s, "");
    const path = prefix.length === 0 ? name : `${prefix}/${name}`;
    const sizeText = header.subarray(124, 136).toString("ascii").replace(/\0.*$/s, "").trim();
    const modeText = header.subarray(100, 108).toString("ascii").replace(/\0.*$/s, "").trim();
    const size = Number.parseInt(sizeText || "0", 8);
    const mode = Number.parseInt(modeText || "0", 8);
    entries.set(path, { mode, body: archive.subarray(offset + 512, offset + 512 + size) });
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return entries;
}

function execCommand(command, args, cwd, env = process.env, expectedCode = 0) {
  return new Promise((resolveResult, reject) => {
    const child = spawn(command, args, {
      cwd,
      env,
      shell: process.platform === "win32" && !command.endsWith(".exe"),
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdout = [];
    const stderr = [];
    child.stdout.on("data", (chunk) => stdout.push(chunk));
    child.stderr.on("data", (chunk) => stderr.push(chunk));
    child.once("error", reject);
    child.once("close", (code) => {
      const result = { code: code ?? 1, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
      if (result.code !== expectedCode) reject(new Error(`${command} returned ${result.code}, expected ${expectedCode}:\n${result.stdout}\n${result.stderr}`));
      else resolveResult(result);
    });
  });
}

async function pnpm(args, cwd, expectedCode = 0) {
  if (npmExecPath !== undefined) return execCommand(process.execPath, [npmExecPath, ...args], cwd, process.env, expectedCode);
  return execCommand("pnpm", args, cwd, process.env, expectedCode);
}

const server = createServer((request, response) => {
  if (request.method === "GET" && request.url === "/state") {
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ effects }));
    return;
  }
  if (request.method !== "POST") { response.writeHead(404).end(); return; }
  request.resume();
  request.on("end", () => {
    effects += 1;
    response.writeHead(200).end("ok");
  });
});
let effects = 0;
try {
  await mkdir(consumer, { recursive: true });
  await writeFile(resolve(consumer, "package.json"), JSON.stringify({ private: true, type: "module", packageManager: "pnpm@9.15.5" }, null, 2));
  const version = packageVersion(root);
  const tarball = `webhooklab-${version}.tgz`;
  await pnpm(["pack", "--pack-destination", temporary], packageDirectory);
  const packedPath = resolve(temporary, tarball);
  const entries = inspectTarball(await readFile(packedPath));
  const requiredEntries = [
    "package/package.json", "package/README.md", "package/LICENSE", "package/CHANGELOG.md",
    "package/dist/index.js", "package/dist/index.d.ts", "package/dist/cli/main.js",
    "package/schemas/report-v1.schema.json",
  ];
  for (const entry of requiredEntries) if (!entries.has(entry)) throw new Error(`package tarball omitted ${entry}`);
  const packageManifest = JSON.parse(entries.get("package/package.json").body.toString("utf8"));
  if (packageManifest.version !== version || packageManifest.license !== "MIT" || packageManifest.publishConfig?.provenance !== true) throw new Error("package manifest release metadata is incomplete");
  if ((entries.get("package/dist/cli/main.js").mode & 0o111) === 0) throw new Error("packed CLI executable does not have executable permissions");
  // The isolated consumer has no package-manager metadata cache. Resolve the
  // packed tarball's public runtime dependencies from the registry here; the
  // separate test command enforces zero non-loopback requests in the offline
  // test suite itself.
  await pnpm(["add", "--store-dir", resolve(root, ".pnpm-store"), "--dir", consumer, packedPath], root);

  const binary = (args, expectedCode = 0) => pnpm(["exec", "webhooklab", ...args], consumer, expectedCode);

  const providers = await binary(["providers"]);
  for (const provider of ["custom", "stripe", "github"]) if (!providers.stdout.includes(provider)) throw new Error(`packed CLI omitted provider ${provider}`);
  const initialized = await binary(["init", "starter"]);
  if (!initialized.stdout.includes("Created starter")) throw new Error("packed CLI init failed");
  if (!(await readFile(resolve(consumer, "node_modules/webhooklab/schemas/report-v1.schema.json"), "utf8")).includes('"const": 1')) throw new Error("report schema missing from tarball");

  await execCommand(process.execPath, ["--input-type=module", "-e", `const sdk = await import("webhooklab"); for (const name of ["defineConfig", "defineScenario", "runScenario", "compileScenario", "expectState", "customProvider", "stripe", "github"]) if (!(name in sdk)) throw new Error("packed SDK missing " + name);`], consumer);
  const blockedImport = await execCommand(process.execPath, ["--input-type=module", "-e", `await import("webhooklab/internal").then(() => process.exit(1), error => { if (error.code !== "ERR_PACKAGE_PATH_NOT_EXPORTED") process.exit(1); });`], consumer);
  if (blockedImport.code !== 0) throw new Error("package export map exposed an internal entry point");

  const address = await new Promise((resolveAddress, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const listening = server.address();
      if (listening === null || typeof listening === "string") reject(new Error("loopback fixture failed to bind"));
      else resolveAddress(listening);
    });
  });
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const configPath = resolve(consumer, "webhooklab.config.mjs");
  const scenarioPath = resolve(consumer, "five-duplicates.webhook.mjs");
  await writeFile(configPath, `import { customProvider, defineConfig } from "webhooklab";\nexport default defineConfig({target:{baseUrl:${JSON.stringify(baseUrl)}},providers:{custom:customProvider({id:"custom"})},state:{app:{name:"app",async read(){const response=await fetch(${JSON.stringify(`${baseUrl}/state`)});return await response.json();}}}});\n`);
  await writeFile(scenarioPath, `import { defineScenario, expectState } from "webhooklab";\nexport default defineScenario({name:"packed consumer exactly-once",deliveries:[{kind:"duplicate",provider:"custom",count:5,concurrency:5,event:{id:"evt_packed",type:"test",data:null}}],assertions:[expectState("app",(state,check)=>check.equal(state.effects,1,"five deliveries must cause one effect"))]});\n`);
  const validate = await binary(["validate", "five-duplicates.webhook.mjs", "-c", "webhooklab.config.mjs"]);
  if (!validate.stdout.includes("Validated 1 scenario")) throw new Error("packed CLI validate failed");
  const planned = await binary(["plan", "five-duplicates.webhook.mjs", "-c", "webhooklab.config.mjs", "--json"]);
  if (JSON.parse(planned.stdout).deliveries.length !== 5) throw new Error("packed CLI plan produced the wrong count");
  const run = await binary(["run", "five-duplicates.webhook.mjs", "-c", "webhooklab.config.mjs", "--reporter", "json", "--stdout"], 1);
  const report = JSON.parse(run.stdout);
  const observedState = await fetch(`${baseUrl}/state`).then((response) => response.json());
  if (report.status !== "failed" || report.scenarios[0]?.attempts.length !== 5 || observedState.effects !== 5) throw new Error("packed CLI failed to detect the five-success duplicate side effect");

  const typeScript = resolve(consumer, "public-contract.ts");
  await writeFile(typeScript, `import { compileScenario, customProvider, defineConfig, defineScenario, expectState, runScenario, type RunResult } from "webhooklab";\nconst config = defineConfig({ target: { baseUrl: "http://127.0.0.1:3000" }, providers: { custom: customProvider({ id: "custom" }) } });\nconst scenario = defineScenario({ name: "typed", deliveries: [{ kind: "single", provider: "custom", event: { id: "evt", type: "event", data: {} } }], assertions: [expectState<{ count: number }>("state", (state, check) => check.equal(state.count, 1))] });\nconst plan = compileScenario(scenario);\nconst result: Promise<RunResult> = runScenario(scenario, config);\nvoid plan; void result;\n`);
  const tscPath = resolve(root, "node_modules/typescript/bin/tsc");
  await execCommand(process.execPath, [tscPath, "--noEmit", "--strict", "--skipLibCheck", "--module", "NodeNext", "--moduleResolution", "NodeNext", "--target", "ES2022", "--types", "node", "--typeRoots", resolve(root, "node_modules/@types"), typeScript], root);
  process.stdout.write("Packed consumer verification passed: clean install, runtime exports, declarations, all CLI commands, report schema, and duplicate-state assertion.\n");
} finally {
  server.closeAllConnections();
  if (server.listening) await new Promise((resolveClose) => server.close(() => resolveClose()));
  await rm(temporary, { recursive: true, force: true });
}
