import { customProvider, defineConfig, defineScenario, expectState, runScenario, type StateAdapter } from "webhooklab";

interface State { effects: number }
const state: StateAdapter<State> = {
  name: "state",
  async read() { return { effects: 1 }; },
};

const config = defineConfig({
  target: { baseUrl: "http://127.0.0.1:3000" },
  providers: { custom: customProvider({ id: "custom" }) },
  state: { state },
});
const scenario = defineScenario({
  name: "public type check",
  deliveries: [{ kind: "single", provider: "custom", event: { id: "evt", type: "sample", data: {} } }],
  assertions: [expectState("state", (snapshot: State, check) => check.equal(snapshot.effects, 1))],
});
void runScenario(scenario, config);
