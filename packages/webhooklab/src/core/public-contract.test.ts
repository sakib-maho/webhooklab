import { describe, expect, it } from "vitest";
import { customProvider, defineConfig, defineScenario, expectState, github, stripe, validateConfig, verifyGitHubSignature, verifyStripeSignature } from "../index.js";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { loadProject } from "./config.js";

describe("public SDK contract", () => {
  it("validates definitions without mutating or freezing caller-owned objects", () => {
    const provider = customProvider({ id: "custom" });
    const config = defineConfig({ target: { baseUrl: "http://127.0.0.1:3000" }, providers: { custom: provider } });
    const scenario = defineScenario({ name: "public api", deliveries: [{ kind: "single", provider: "custom", event: { id: "evt", type: "test", data: null } }], assertions: [expectState("db", (state: { count: number }, check) => check.equal(state.count, 1))] });
    expect(Object.isFrozen(config)).toBe(false);
    expect(Object.isFrozen(scenario)).toBe(false);
    expect(Object.isFrozen(scenario.deliveries)).toBe(false);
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

  it("requires explicit protected release approval before npm can pack for publication", () => {
    const guard = resolve(process.cwd(), "packages/webhooklab/scripts/assert-release-approval.mjs");
    const blocked = spawnSync(process.execPath, [guard], { encoding: "utf8", env: { ...process.env, WEBHOOKLAB_RELEASE_APPROVED: "false" } });
    expect(blocked.status).toBe(1);
    expect(blocked.stderr).toContain("protected npm-publish environment");
    const approved = spawnSync(process.execPath, [guard], { encoding: "utf8", env: { ...process.env, WEBHOOKLAB_RELEASE_APPROVED: "true" } });
    expect(approved.status).toBe(0);
  });

  it("exports the provider constructors and timing-safe verifiers", () => {
    expect(typeof stripe).toBe("function");
    expect(typeof github).toBe("function");
    expect(typeof verifyStripeSignature).toBe("function");
    expect(typeof verifyGitHubSignature).toBe("function");
  });

  it("defers remote locality policy from definition to loading/execution boundaries", () => {
    const remote = defineConfig({ target: { baseUrl: "https://example.com" }, providers: {} });
    expect(remote.target.baseUrl).toBe("https://example.com");
    expect(() => validateConfig(remote)).toThrowError(expect.objectContaining({ code: "UNSAFE_TARGET" }));
    expect(() => validateConfig({ ...remote, target: { ...remote.target, allowRemote: true } })).not.toThrow();
  });

  it("loads and validates ESM configuration and scenario without freezing module-owned values", async () => {
    const directory = await mkdtemp(resolve(tmpdir(), "webhooklab-config-"));
    try {
      const configPath = resolve(directory, "webhooklab.config.mjs");
      const scenarioPath = resolve(directory, "scenario.mjs");
      await writeFile(configPath, `export default { target: { baseUrl: "http://127.0.0.1:3000" }, providers: { custom: { id: "custom", encode() {}, sign() {} } } };`);
      await writeFile(scenarioPath, `export default { name: "loaded", deliveries: [{ kind: "single", provider: "custom", event: { id: "evt", type: "test", data: { nested: true } } }] };`);
      const loaded = await loadProject(configPath, scenarioPath);
      expect(loaded.scenario.name).toBe("loaded");
      expect(Object.isFrozen(loaded.config)).toBe(false);
      expect(Object.isFrozen(loaded.scenario)).toBe(false);
      expect(Object.isFrozen(loaded.scenario.deliveries)).toBe(false);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe("release workflow version validation", () => {
  it("accepts any matching semantic version tag and rejects mismatches", async () => {
    const { releaseRefError, packageVersion } = await import(new URL("../../../../scripts/validate-release-ref.mjs", import.meta.url).href) as { releaseRefError: (version: unknown, ref: unknown, pkg: string) => string | undefined; packageVersion: () => string };
    expect(releaseRefError("1.0.0", "refs/tags/v1.0.0", "1.0.0")).toBeUndefined();
    expect(releaseRefError("1.2.3", "refs/tags/v1.2.3", "1.2.3")).toBeUndefined();
    expect(releaseRefError("2.0.0-rc.1", "refs/tags/v2.0.0-rc.1", "2.0.0-rc.1")).toBeUndefined();
    expect(releaseRefError("1.0.1", "refs/tags/v1.0.1", "1.0.0")).toContain("does not match");
    expect(releaseRefError("1.0.0", "refs/heads/main", "1.0.0")).toContain("tag v1.0.0");
    expect(releaseRefError("1.0.0", "refs/tags/v1.0.0-evil", "1.0.0")).toContain("tag v1.0.0");
    expect(releaseRefError("v1.0.0", "refs/tags/vv1.0.0", "v1.0.0")).toContain("semantic version");
    expect(releaseRefError("1.0.0; rm -rf /", "refs/tags/v1.0.0", "1.0.0")).toContain("semantic version");
    expect(packageVersion()).toMatch(/^\d+\.\d+\.\d+/);
  });
});
