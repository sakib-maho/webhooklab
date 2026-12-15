import { describe, expect, it } from "vitest";
import { compileScenario, scheduledDelayAt } from "./plan.js";
import type { ScenarioDefinition } from "./types.js";

const scenario: ScenarioDefinition = {
  name: "stable fixture",
  deliveries: [{ kind: "duplicate", provider: "custom", event: { id: "evt_1", type: "test", data: { value: 1 } }, count: 5 }],
};

describe("compileScenario", () => {
  it("calculates schedule waits against a controllable fake clock", () => {
    const clock = { now: 1_000 };
    expect(scheduledDelayAt(clock.now, 25, clock.now)).toBe(25);
    clock.now += 10;
    expect(scheduledDelayAt(1_000, 25, clock.now)).toBe(15);
    clock.now += 20;
    expect(scheduledDelayAt(1_000, 25, clock.now)).toBe(0);
  });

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

  it("freezes only detached plan data and leaves nested inputs mutable", () => {
    const input: ScenarioDefinition = { name: "copy", deliveries: [{ kind: "single", provider: "custom", event: { id: "evt", type: "x", data: { value: 1 } } }] };
    const plan = compileScenario(input);
    expect(Object.isFrozen(plan.deliveries[0]?.event.data)).toBe(true);
    expect(Object.isFrozen(input)).toBe(false);
    expect(Object.isFrozen(input.deliveries)).toBe(false);
    const firstDelivery = input.deliveries[0];
    if (firstDelivery === undefined || firstDelivery.kind !== "single") throw new Error("fixture delivery is missing");
    (firstDelivery.event.data as { value: number }).value = 2;
    expect((plan.deliveries[0]?.event.data as { value: number }).value).toBe(1);
  });
});
