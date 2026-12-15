#!/usr/bin/env node
import { Command } from "commander";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { compileScenario } from "../core/plan.js";
import { runScenario } from "../core/runner.js";
import type { ScenarioDefinition, WebhookLabConfig } from "../core/types.js";

const program = new Command();
program.name("webhooklab").description("Deterministic local webhook reliability testing").version("0.1.0");
program.command("providers").description("List available provider types").action(() => {
  process.stdout.write("custom (unsigned, HMAC-SHA256, HMAC-SHA512)\n");
});
program.command("validate").argument("<config>").argument("<scenario>").action(async (configPath: string, scenarioPath: string) => {
  const [{ default: config }, { default: scenario }] = await Promise.all([import(pathToFileURL(configPath).href), import(pathToFileURL(scenarioPath).href)]) as [{ default: WebhookLabConfig }, { default: ScenarioDefinition }];
  const plan = compileScenario(scenario, config.maxDeliveries === undefined ? {} : { maxDeliveries: config.maxDeliveries });
  process.stdout.write(`valid ${plan.scenario} (${plan.deliveries.length} deliveries; seed ${plan.seed})\n`);
});
program.command("plan").argument("<config>").argument("<scenario>").option("--seed <seed>").option("--json").action(async (configPath: string, scenarioPath: string, options: { seed?: string; json?: boolean }) => {
  const [{ default: config }, { default: scenario }] = await Promise.all([import(pathToFileURL(configPath).href), import(pathToFileURL(scenarioPath).href)]) as [{ default: WebhookLabConfig }, { default: ScenarioDefinition }];
  const plan = compileScenario(scenario, { ...(options.seed === undefined ? {} : { seed: options.seed }), ...(config.maxDeliveries === undefined ? {} : { maxDeliveries: config.maxDeliveries }) });
  process.stdout.write(options.json ? `${JSON.stringify(plan, null, 2)}\n` : `${plan.scenario} seed=${plan.seed} deliveries=${plan.deliveries.length}\n`);
});
program.command("run").argument("<config>").argument("<scenario>").option("--seed <seed>").action(async (configPath: string, scenarioPath: string, options: { seed?: string }) => {
  const [{ default: config }, { default: scenario }] = await Promise.all([import(pathToFileURL(configPath).href), import(pathToFileURL(scenarioPath).href)]) as [{ default: WebhookLabConfig }, { default: ScenarioDefinition }];
  const result = await runScenario(scenario, config, options.seed === undefined ? {} : { seed: options.seed });
  process.stdout.write(`${result.status.toUpperCase()} ${result.scenario} (${result.attempts.length} deliveries)\n`);
  process.exitCode = result.status === "passed" ? 0 : 1;
});
program.command("init").argument("[directory]").description("Create a starter config and scenario").action(async (directory = ".") => {
  const { mkdir, writeFile } = await import("node:fs/promises");
  const { resolve } = await import("node:path");
  const root = resolve(directory);
  await mkdir(root, { recursive: true });
  await writeFile(resolve(root, "webhooklab.config.ts"), `import { customProvider } from "webhooklab";\nexport default { target: { baseUrl: "http://127.0.0.1:3000" }, providers: { custom: customProvider({ id: "custom" }) } };\n`, { flag: "wx" });
  process.stdout.write(`created starter config in ${root}\n`);
});

try {
  await program.parseAsync(process.argv);
} catch {
  process.stderr.write("webhooklab: command failed (details omitted for secret safety)\n");
  process.exitCode = 2;
}
