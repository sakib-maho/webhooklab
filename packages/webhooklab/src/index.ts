export { compileScenario } from "./core/plan.js";
export { runScenario } from "./core/runner.js";
export { customProvider } from "./providers/custom.js";
export { loadProject, validateConfig } from "./core/config.js";
export { expectState } from "./core/state-assertions.js";
export { WebhookLabError } from "./core/types.js";
export type {
  AssertionCallback,
  AssertionCheck,
  AssertionDefinition,
  AssertionResult,
  DeliveryInput,
  DeliveryPlan,
  EncodedEvent,
  PlannedDelivery,
  RunOptions,
  RunResult,
  ScenarioDefinition,
  SignedRequest,
  StateAdapter,
  StateReadContext,
  WebhookEvent,
  WebhookLabConfig,
  WebhookProvider,
} from "./core/types.js";

/** Validate and freeze an SDK configuration. */
export function defineConfig(config: import("./core/types.js").WebhookLabConfigInput): import("./core/types.js").WebhookLabConfig {
  validateConfig(config);
  return Object.freeze(config as import("./core/types.js").WebhookLabConfig);
}

/** Define a scenario while retaining its inferred assertion state types. */
export function defineScenario<T extends import("./core/types.js").ScenarioDefinition>(scenario: T): T {
  return Object.freeze(scenario);
}

import { validateConfig } from "./core/config.js";
