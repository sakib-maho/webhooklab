import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(import.meta.dirname, "..");
const temporary = await mkdtemp(resolve(tmpdir(), "webhooklab-offline-test-"));
const marker = resolve(temporary, "external-requests.txt");
const guard = pathToFileURL(resolve(root, "scripts/offline-network-guard.mjs")).href;
const vitest = resolve(root, "node_modules/vitest/vitest.mjs");
const priorOptions = process.env.NODE_OPTIONS;
const nodeOptions = [priorOptions, `--import=${guard}`].filter((part) => part !== undefined && part.length > 0).join(" ");
let code = 1;
try {
  code = await new Promise((resolveCode, reject) => {
    const child = spawn(process.execPath, [vitest, "run"], {
      cwd: root,
      env: { ...process.env, NODE_OPTIONS: nodeOptions, WEBHOOKLAB_OFFLINE_GUARD_MARKER: marker },
      stdio: "inherit",
    });
    child.once("error", reject);
    child.once("close", (exitCode) => resolveCode(exitCode ?? 1));
  });
  try {
    const info = await stat(marker);
    const blocked = await readFile(marker, "utf8");
    process.stderr.write(`Offline Fetch guard blocked ${info.size === 0 ? 0 : blocked.trim().split("\n").length} non-loopback request(s):\n${blocked}`);
    code = 1;
  } catch (error) {
    if (error === null || typeof error !== "object" || !("code" in error) || error.code !== "ENOENT") throw error;
  }
} finally {
  await rm(temporary, { recursive: true, force: true });
}
if (code === 0) process.stdout.write("Offline verification passed: the test suite made no non-loopback Fetch requests.\n");
process.exitCode = code;
