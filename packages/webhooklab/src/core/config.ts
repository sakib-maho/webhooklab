import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { WebhookLabError, type LoadProjectOptions, type ScenarioDefinition, type WebhookLabConfig } from "./types.js";
import { compileScenario } from "./plan.js";
import { ConfigSchema } from "./validation.js";
import { SecretRegistry } from "./secrets.js";

function isLoopback(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return host === "localhost" || host.endsWith(".localhost") || host === "::1" || /^127(?:\.\d{1,3}){3}$/.test(host);
}

/** Validate a config object and verify every provider/state adapter has the required runtime shape. */
export function validateConfig(input: unknown, options: { readonly deferRemoteTargetPolicy?: boolean } = {}): asserts input is WebhookLabConfig {
  const parsed = ConfigSchema.safeParse(input);
  if (!parsed.success) throw new WebhookLabError("INVALID_CONFIG", "Configuration is invalid");
  const config = input as WebhookLabConfig;
  const target = new URL(config.target.baseUrl);
  if (target.search !== "" || target.hash !== "" || target.username !== "" || target.password !== "") throw new WebhookLabError("INVALID_CONFIG", "Target URL must not contain credentials, query parameters, or fragments");
  if (target.protocol !== "http:" && target.protocol !== "https:") throw new WebhookLabError("UNSAFE_TARGET", "Target must use HTTP or HTTPS");
  if (!isLoopback(target.hostname) && config.target.allowRemote !== true && options.deferRemoteTargetPolicy !== true) throw new WebhookLabError("UNSAFE_TARGET", "Remote targets require allowRemote: true");
  if (config.target.followRedirects === true) throw new WebhookLabError("UNSAFE_REDIRECTS", "Redirect following is disabled in Phase 1");
  for (const [key, provider] of Object.entries(config.providers)) {
    if (provider === null || typeof provider !== "object" || typeof provider.encode !== "function" || typeof provider.sign !== "function" || provider.id !== key) {
      throw new WebhookLabError("INVALID_CONFIG", "Provider definitions must be valid and keyed by provider id");
    }
    if (provider.path !== undefined) {
      if (typeof provider.path !== "string") throw new WebhookLabError("INVALID_CONFIG", "Provider path must be a string");
      let destination: URL;
      try { destination = new URL(provider.path, target); }
      catch { throw new WebhookLabError("INVALID_CONFIG", "Provider path must be a valid URL path"); }
      if (destination.origin !== target.origin || destination.username !== "" || destination.password !== "") throw new WebhookLabError("UNSAFE_TARGET", "Provider path cannot change target origin");
    }
    if (provider.sensitiveHeaders !== undefined && (!Array.isArray(provider.sensitiveHeaders) || provider.sensitiveHeaders.some((name) => typeof name !== "string"))) {
      throw new WebhookLabError("INVALID_CONFIG", "Provider sensitive headers must be a list of names");
    }
  }
  for (const [key, adapter] of Object.entries(config.state ?? {})) {
    if (adapter === null || typeof adapter !== "object" || adapter.name !== key || typeof adapter.read !== "function" || adapter.dispose !== undefined && typeof adapter.dispose !== "function") {
      throw new WebhookLabError("INVALID_CONFIG", "State adapters must be valid and keyed by adapter name");
    }
  }
  if (config.maxConcurrency !== undefined && config.maxConcurrency > 1_000) throw new WebhookLabError("INVALID_CONFIG", "Concurrency exceeds the supported maximum");
  if (config.secretRegistry !== undefined && (config.secretRegistry === null || typeof config.secretRegistry !== "object" || typeof config.secretRegistry.register !== "function" || typeof config.secretRegistry.registerDerived !== "function" || typeof config.secretRegistry.redact !== "function")) {
    throw new WebhookLabError("INVALID_CONFIG", "Secret registry does not implement the required contract");
  }
  if (config.secretRegistry !== undefined) {
    for (const provider of Object.values(config.providers)) {
      try { provider.registerSecrets?.(config.secretRegistry); } catch { throw new WebhookLabError("INVALID_CONFIG", "Provider secrets could not be registered"); }
    }
  }
}

/** Load an ESM config/scenario module from an explicit path, validate it, and compile before any HTTP request. */
export async function loadProject(configPath: string, scenarioPath: string, options: LoadProjectOptions = {}): Promise<{ config: WebhookLabConfig; scenario: ScenarioDefinition }> {
  let configModule: unknown;
  let scenarioModule: unknown;
  try {
    const suffix = options.cacheKey === undefined ? "" : `?webhooklab=${encodeURIComponent(options.cacheKey)}`;
    [configModule, scenarioModule] = await Promise.all([
      import(`${pathToFileURL(resolve(configPath)).href}${suffix}`),
      import(`${pathToFileURL(resolve(scenarioPath)).href}${suffix}`),
    ]);
  } catch {
    throw new WebhookLabError("LOAD_FAILED", "Could not load config or scenario module");
  }
  if (configModule === null || typeof configModule !== "object" || !("default" in configModule)) throw new WebhookLabError("INVALID_CONFIG", "Config module must have a default export");
  if (scenarioModule === null || typeof scenarioModule !== "object" || !("default" in scenarioModule)) throw new WebhookLabError("INVALID_SCENARIO", "Scenario module must have a default export");
  const importedConfig = configModule.default;
  const scenario = scenarioModule.default;
  if (importedConfig === null || typeof importedConfig !== "object" || !("target" in importedConfig) || !("providers" in importedConfig)) throw new WebhookLabError("INVALID_CONFIG", "Config module must export a config object");
  const configValue = importedConfig as WebhookLabConfig;
  const configuredRegistry = (configValue as WebhookLabConfig & { readonly secretRegistry?: SecretRegistry | null }).secretRegistry;
  const registry = configuredRegistry === null ? configuredRegistry : configuredRegistry ?? new SecretRegistry();
  const config: WebhookLabConfig = {
    ...configValue,
    target: { ...configValue.target, ...(options.allowRemote === true ? { allowRemote: true } : {}) },
    secretRegistry: registry,
  };
  validateConfig(config);
  const compiled = compileScenario(scenario as ScenarioDefinition, { ...(config.maxDeliveries === undefined ? {} : { maxDeliveries: config.maxDeliveries }), ...(config.target.defaultTimeoutMs === undefined ? {} : { defaultTimeoutMs: config.target.defaultTimeoutMs }) });
  for (const delivery of compiled.deliveries) {
    if (config.providers[delivery.provider] === undefined) throw new WebhookLabError("INVALID_SCENARIO", "Scenario references an unknown provider");
  }
  for (const assertion of (scenario as ScenarioDefinition).assertions ?? []) {
    if (assertion.kind === "state" && (assertion.adapter === undefined || config.state?.[assertion.adapter] === undefined)) throw new WebhookLabError("INVALID_SCENARIO", "Scenario references an unknown state adapter");
  }
  return { config, scenario: scenario as ScenarioDefinition };
}
