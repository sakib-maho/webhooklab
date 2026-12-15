import { defineScenario, expectState } from "../../packages/webhooklab/dist/index.js";

export default defineScenario({
  name: "invoice fulfillment remains exactly once",
  seed: "invoice-once-v1",
  deliveries: [{
    kind: "duplicate",
    provider: "custom",
    count: 5,
    concurrency: 5,
    event: { id: "evt_example_invoice_paid", type: "invoice.paid", data: { invoiceId: "in_example" } },
  }],
  assertions: [
    expectState("app", (state, check) => {
      check.equal(state.effects, 1, "duplicate side effects");
    }),
  ],
});
