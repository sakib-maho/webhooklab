#!/usr/bin/env node
import { executeCli } from "./program.js";

const controller = new AbortController();
let interrupted = false;
const onInterrupt = (): void => {
  interrupted = true;
  controller.abort();
};
process.on("SIGINT", onInterrupt);

try {
  const exitCode = await executeCli(process.argv.slice(2), {
    cwd: process.cwd(),
    stdout: process.stdout,
    stderr: process.stderr,
    signal: controller.signal,
    platform: process.platform,
    env: process.env,
  });
  process.exitCode = interrupted ? 130 : exitCode;
} finally {
  process.off("SIGINT", onInterrupt);
}
