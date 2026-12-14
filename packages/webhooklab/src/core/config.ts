import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { WebhookLabError, type ScenarioDefinition, type WebhookLabConfig } from "./types.js";
import { compileScenario } from "./plan.js";
import { ConfigSchema } from "./validation.js";

/** Validate a config object and verify every provider/state adapter has the required runtime shape. */
export function validateConfig(input: unknown): asserts input is WebhookLabConfig {
  const parsed = ConfigSchema.safeParse(input);
  if (!parsed.success) throw new WebhookLabError("INVALID_CONFIG", "Configuration is invalid");
  const config = input as WebhookLabConfig;
  const target = new URL(config.target.baseUrl);
  if (target.search !== "" || target.hash !== "" || target.username !== "" || target.password !== "") throw new WebhookLabError("INVALID_CONFIG", "Target URL must not contain credentials, query parameters, or fragments");
  for (const [key, provider] of Object.entries(config.providers)) {
    if (provider === null || typeof provider !== "object" || typeof provider.encode !== "function" || typeof provider.sign !== "function" || provider.id !== key) {
      throw new WebhookLabError("INVALID_CONFIG", "Provider definitions must be valid and keyed by provider id");
    }
  }
  for (const [key, adapter] of Object.entries(config.state ?? {})) {
    if (adapter === null || typeof adapter !== "object" || adapter.name !== key || typeof adapter.read !== "function" || adapter.dispose !== undefined && typeof adapter.dispose !== "function") {
      throw new WebhookLabError("INVALID_CONFIG", "State adapters must be valid and keyed by adapter name");
    }
  }
  if (config.maxConcurrency !== undefined && config.maxConcurrency > 1_000) throw new WebhookLabError("INVALID_CONFIG", "Concurrency exceeds the supported maximum");
}

/** Load an ESM config/scenario module from an explicit path, validate it, and compile before any HTTP request. */
export async function loadProject(configPath: string, scenarioPath: string): Promise<{ config: WebhookLabConfig; scenario: ScenarioDefinition }> {
  let configModule: unknown;
  let scenarioModule: unknown;
  try {
    [configModule, scenarioModule] = await Promise.all([
      import(pathToFileURL(resolve(configPath)).href),
      import(pathToFileURL(resolve(scenarioPath)).href),
    ]);
  } catch {
    throw new WebhookLabError("LOAD_FAILED", "Could not load config or scenario module");
  }
  if (configModule === null || typeof configModule !== "object" || !("default" in configModule)) throw new WebhookLabError("INVALID_CONFIG", "Config module must have a default export");
  if (scenarioModule === null || typeof scenarioModule !== "object" || !("default" in scenarioModule)) throw new WebhookLabError("INVALID_SCENARIO", "Scenario module must have a default export");
  const config = configModule.default;
  const scenario = scenarioModule.default;
  validateConfig(config);
  const compiled = compileScenario(scenario as ScenarioDefinition, config.maxDeliveries === undefined ? {} : { maxDeliveries: config.maxDeliveries });
  for (const delivery of compiled.deliveries) {
    if (config.providers[delivery.provider] === undefined) throw new WebhookLabError("INVALID_SCENARIO", "Scenario references an unknown provider");
  }
  for (const assertion of (scenario as ScenarioDefinition).assertions ?? []) {
    if (assertion.kind === "state" && (assertion.adapter === undefined || config.state?.[assertion.adapter] === undefined)) throw new WebhookLabError("INVALID_SCENARIO", "Scenario references an unknown state adapter");
  }
  return { config, scenario: Object.freeze(scenario as ScenarioDefinition) };
}
