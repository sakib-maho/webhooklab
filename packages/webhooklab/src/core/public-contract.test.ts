import { describe, expect, it } from "vitest";
import { customProvider, defineConfig, defineScenario, expectState } from "../index.js";

describe("public SDK contract", () => {
  it("exports immutable typed definitions and validates strict config", () => {
    const provider = customProvider({ id: "custom" });
    const config = defineConfig({ target: { baseUrl: "http://127.0.0.1:3000" }, providers: { custom: provider } });
    const scenario = defineScenario({ name: "public api", deliveries: [{ kind: "single", provider: "custom", event: { id: "evt", type: "test", data: null } }], assertions: [expectState("db", (state: { count: number }, check) => check.equal(state.count, 1))] });
    expect(Object.isFrozen(config)).toBe(true);
    expect(Object.isFrozen(scenario)).toBe(true);
    expect(() => defineConfig({ target: { baseUrl: "http://127.0.0.1", surprise: true }, providers: {} } as never)).toThrowError("Configuration is invalid");
  });

  it("does not expose internal paths through package export map", async () => {
    const packageJson = await import("../../package.json", { with: { type: "json" } }) as { default: { exports: Record<string, unknown> } };
    expect(Object.keys(packageJson.default.exports)).toEqual(["."]);
  });

  it("keeps runtime and declaration exports rooted at the documented entry", async () => {
    const exports = await import("../../package.json", { with: { type: "json" } }) as { default: { exports: Record<string, { import: string; types: string }> } };
    expect(exports.default.exports["."]).toEqual({ types: "./dist/index.d.ts", import: "./dist/index.js" });
  });
});
