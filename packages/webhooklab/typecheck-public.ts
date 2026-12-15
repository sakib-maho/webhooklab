import { customProvider, defineConfig, defineScenario, expectResponseStatus, expectState, runScenario, SecretRegistry, WebhookLabExecutionError, type RunResult, type StateAdapter, type WebhookLabConfigInput } from "webhooklab";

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
void new WebhookLabExecutionError("SAMPLE", "typed sample error");
