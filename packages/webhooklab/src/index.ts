export { compileScenario } from "./core/plan.js";
export { runScenario } from "./core/runner.js";
export { customProvider } from "./providers/custom.js";
export { github, verifyGitHubSignature } from "./providers/github.js";
export { stripe, verifyStripeSignature } from "./providers/stripe.js";
export { loadProject, validateConfig } from "./core/config.js";
export { expectResponseStatus, expectState } from "./core/state-assertions.js";
export { SecretRegistry } from "./core/secrets.js";
export { WebhookLabError, WebhookLabExecutionError } from "./core/types.js";
export type {
  AssertionCallback,
  AssertionCheck,
  AssertionDefinition,
  StateAssertionDefinition,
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
  WebhookLabConfigInput,
  WebhookProvider,
  SignatureMutation,
  LoadProjectOptions,
} from "./core/types.js";
export type { StripeProviderOptions, StripeVerifyOptions } from "./providers/stripe.js";
export type { GitHubProviderOptions } from "./providers/github.js";

/** Validate an SDK configuration without taking ownership of caller objects. */
export function defineConfig(config: import("./core/types.js").WebhookLabConfigInput): import("./core/types.js").WebhookLabConfig {
  // Target locality is enforced when a project is loaded or executed so the CLI's explicit
  // --allow-remote opt-in can be applied before policy validation.
  validateConfig(config, { deferRemoteTargetPolicy: true });
  return config as import("./core/types.js").WebhookLabConfig;
}

/** Define a scenario while retaining its inferred assertion state types. */
export function defineScenario<T extends import("./core/types.js").ScenarioDefinition>(scenario: T): T {
  return scenario;
}

import { validateConfig } from "./core/config.js";
