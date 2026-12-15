import { customProvider, defineConfig, defineScenario, expectResponseStatus, expectState, github, loadProject, runScenario, SecretRegistry, stripe, verifyGitHubSignature, verifyStripeSignature, WebhookLabExecutionError, type GitHubProviderOptions, type LoadProjectOptions, type RunResult, type StateAdapter, type StripeProviderOptions, type WebhookLabConfigInput } from "webhooklab";

interface State { effects: number }
const state: StateAdapter<State> = {
  name: "state",
  async read() { return { effects: 1 }; },
};

const registry = new SecretRegistry();
registry.register("typecheck-secret");
const configInput: WebhookLabConfigInput = {
  target: { baseUrl: "http://127.0.0.1:3000" },
  providers: { custom: customProvider({ id: "custom", secretRegistry: registry }) },
  state: { state },
  secretRegistry: registry,
};
const stripeOptions: StripeProviderOptions = { secret: "local-stripe-secret", secretRegistry: registry };
const githubOptions: GitHubProviderOptions = { secret: "local-github-secret", eventName: "push", secretRegistry: registry };
const stripeProvider = stripe(stripeOptions);
const githubProvider = github(githubOptions);
const projectOptions: LoadProjectOptions = { allowRemote: false, cacheKey: "public-contract" };
verifyStripeSignature(new Uint8Array(), "", "secret", { now: new Date(0), toleranceSeconds: 0 });
verifyGitHubSignature(new Uint8Array(), "", "secret");
const config = defineConfig(configInput);
const scenario = defineScenario({
  name: "public type check",
  deliveries: [{ kind: "single", provider: "custom", event: { id: "evt", type: "sample", data: {} } }],
  assertions: [
    expectResponseStatus(200),
    expectState("state", (snapshot: State, check) => {
      check.equal(snapshot.effects, 1);
      check.match("ready", /^ready$/);
    }, { eventually: { timeoutMs: 250, intervalMs: 10 } }),
  ],
});
const result: Promise<RunResult> = runScenario(scenario, config);
void result;
void loadProject("webhooklab.config.mjs", "sample.webhook.mjs", projectOptions);
void new WebhookLabExecutionError("SAMPLE", "typed sample error");
void stripeProvider;
void githubProvider;
