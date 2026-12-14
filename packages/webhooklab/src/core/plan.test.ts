import { describe, expect, it } from "vitest";
import { compileScenario } from "./plan.js";
import type { ScenarioDefinition } from "./types.js";

const scenario: ScenarioDefinition = {
  name: "stable fixture",
  deliveries: [{ kind: "duplicate", provider: "custom", event: { id: "evt_1", type: "test", data: { value: 1 } }, count: 5 }],
};

describe("compileScenario", () => {
  it("is byte stable over one hundred runs and freezes all plan records", () => {
    const outputs = Array.from({ length: 100 }, () => JSON.stringify(compileScenario(scenario)));
    expect(new Set(outputs).size).toBe(1);
    const plan = compileScenario(scenario);
    expect(Object.isFrozen(plan)).toBe(true);
    expect(Object.isFrozen(plan.deliveries)).toBe(true);
    expect(Object.isFrozen(plan.deliveries[0])).toBe(true);
  });

  it("keeps output byte-identical for an explicitly supplied seed across 100 compiles", () => {
    const outputs = Array.from({ length: 100 }, () => JSON.stringify(compileScenario(scenario, { seed: "repeatable" })));
    expect(new Set(outputs)).toEqual(new Set([outputs[0]]));
  });

  it("rejects malformed sequence permutations and unknown keys", () => {
    expect(() => compileScenario({ ...scenario, unexpected: true } as ScenarioDefinition)).toThrowError("Scenario definition is invalid");
    expect(() => compileScenario({ name: "bad", deliveries: [{ kind: "sequence", provider: "custom", events: [{ id: "1", type: "x", data: null }, { id: "2", type: "x", data: null }], order: [0, 0] }] })).toThrowError("permutation");
  });

  it("bounds delivery counts before producing a plan", () => {
    expect(() => compileScenario(scenario, { maxDeliveries: 4 })).toThrowError("delivery limit");
  });
});
