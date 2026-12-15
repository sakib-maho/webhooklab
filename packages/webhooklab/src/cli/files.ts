import { randomUUID } from "node:crypto";
import { link, lstat, mkdir, open, readFile, readdir, rename, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { WebhookLabError } from "../core/types.js";

const CONFIG_NAMES = ["webhooklab.config.ts", "webhooklab.config.mts", "webhooklab.config.js", "webhooklab.config.mjs"] as const;
const DEFAULT_SCENARIO_PATTERN = "**/*.webhook.{ts,js,mts,mjs}";
const EXCLUDED_DIRECTORIES = new Set([".git", "node_modules", "dist", "coverage", "build", "out"]);

function isWorkspaceRoot(directory: string, names: ReadonlySet<string>): Promise<boolean> {
  if (names.has("pnpm-workspace.yaml")) return Promise.resolve(true);
  if (!names.has("package.json")) return Promise.resolve(false);
  return readFile(join(directory, "package.json"), "utf8").then((source) => {
    try {
      const manifest = JSON.parse(source) as { workspaces?: unknown };
      return Array.isArray(manifest.workspaces) || manifest.workspaces !== null && typeof manifest.workspaces === "object";
    } catch {
      return false;
    }
  }).catch(() => false);
}

/** Find the nearest supported config and stop once an enclosing workspace root is reached. */
export async function discoverConfig(cwd: string): Promise<string> {
  let current = resolve(cwd);
  while (true) {
    const entries = await readdir(current, { withFileTypes: true });
    const names = new Set(entries.map((entry) => entry.name));
    const matches = CONFIG_NAMES.filter((name) => names.has(name));
    if (matches.length > 1) throw new WebhookLabError("CONFIG_DISCOVERY_AMBIGUOUS", "Multiple webhooklab config modules exist in one directory");
    if (matches[0] !== undefined) return join(current, matches[0]);
    if (await isWorkspaceRoot(current, names)) break;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  throw new WebhookLabError("CONFIG_NOT_FOUND", "No webhooklab config module was found");
}

function hasGlob(pattern: string): boolean {
  return /[*?{]/.test(pattern);
}

function globExpression(pattern: string): RegExp {
  let source = "^";
  for (let index = 0; index < pattern.length;) {
    const char = pattern[index] ?? "";
    if (char === "*" && pattern[index + 1] === "*") {
      index += 2;
      if (pattern[index] === "/") {
        source += "(?:.*/)?";
        index += 1;
      } else source += ".*";
      continue;
    }
    if (char === "*") { source += "[^/]*"; index += 1; continue; }
    if (char === "?") { source += "[^/]"; index += 1; continue; }
    if (char === "{") {
      const end = pattern.indexOf("}", index + 1);
      if (end < 0) throw new WebhookLabError("INVALID_PATTERN", "Scenario glob pattern is invalid");
      const choices = pattern.slice(index + 1, end).split(",");
      if (choices.length < 2 || choices.some((choice) => choice.length === 0)) throw new WebhookLabError("INVALID_PATTERN", "Scenario glob pattern is invalid");
      source += `(?:${choices.map((choice) => choice.replace(/[|\\{}()[\]^$+?.]/g, "\\$&")).join("|")})`;
      index = end + 1;
      continue;
    }
    source += char.replace(/[|\\{}()[\]^$+?.]/g, "\\$&");
    index += 1;
  }
  return new RegExp(`${source}$`);
}

function toPosix(path: string): string {
  return path.split(sep).join("/");
}

async function walk(directory: string, root: string, visit: (path: string) => void): Promise<void> {
  let entries;
  try { entries = await readdir(directory, { withFileTypes: true }); }
  catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
    throw new WebhookLabError("SCENARIO_DISCOVERY_FAILED", "Could not enumerate scenario files");
  }
  entries.sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
  for (const entry of entries) {
    const fullPath = join(directory, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      if (entry.name.startsWith(".") || EXCLUDED_DIRECTORIES.has(entry.name)) continue;
      await walk(fullPath, root, visit);
    } else if (entry.isFile()) visit(fullPath);
  }
}

/** Expand explicit scenario paths and a deliberately small deterministic glob dialect. */
export async function expandScenarios(patterns: readonly string[], cwd: string): Promise<string[]> {
  const selected = patterns.length === 0 ? [DEFAULT_SCENARIO_PATTERN] : patterns;
  const paths = new Set<string>();
  for (const rawPattern of selected) {
    const absolutePattern = resolve(cwd, rawPattern);
    if (!hasGlob(rawPattern)) {
      let info;
      try { info = await lstat(absolutePattern); } catch { throw new WebhookLabError("SCENARIO_NOT_FOUND", "A requested scenario file was not found"); }
      if (!info.isFile() || info.isSymbolicLink()) throw new WebhookLabError("INVALID_SCENARIO_PATH", "Scenario path must name a regular file");
      paths.add(absolutePattern);
      continue;
    }

    const normalized = toPosix(absolutePattern);
    const segments = normalized.split("/");
    const magicSegment = segments.findIndex((segment) => /[*?{]/.test(segment));
    if (magicSegment < 0) throw new WebhookLabError("INVALID_PATTERN", "Scenario glob pattern is invalid");
    const rootSegments = segments.slice(0, magicSegment);
    const root = resolve(sep === "\\" ? rootSegments.join(sep) : `/${rootSegments.filter(Boolean).join("/")}`);
    const relativePattern = segments.slice(magicSegment).join("/");
    const expression = globExpression(relativePattern);
    const matches: string[] = [];
    try {
      const rootInfo = await lstat(root);
      if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) throw new WebhookLabError("INVALID_PATTERN", "Scenario glob root must be a regular directory");
    } catch (error) {
      if (error instanceof WebhookLabError) throw error;
      if (error !== null && typeof error === "object" && "code" in error && error.code === "ENOENT") throw new WebhookLabError("SCENARIO_NOT_FOUND", "A scenario pattern matched no files");
      throw new WebhookLabError("SCENARIO_DISCOVERY_FAILED", "Could not inspect the scenario pattern root");
    }
    await walk(root, root, (candidate) => {
      if (expression.test(toPosix(relative(root, candidate)))) matches.push(candidate);
    });
    if (matches.length === 0) throw new WebhookLabError("SCENARIO_NOT_FOUND", "A scenario pattern matched no files");
    for (const match of matches) paths.add(match);
  }
  return [...paths].sort((left, right) => {
    const a = toPosix(relative(cwd, left)); const b = toPosix(relative(cwd, right));
    return a < b ? -1 : a > b ? 1 : 0;
  });
}

/** Atomically create a private report file without replacing a concurrent writer's destination. */
export async function writeAtomicReport(path: string, contents: string, force: boolean): Promise<void> {
  const destination = resolve(path);
  const parent = dirname(destination);
  await mkdir(parent, { recursive: true });
  const temporary = join(parent, `.webhooklab-${process.pid}-${randomUUID()}.tmp`);
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  let failure: WebhookLabError | undefined;
  try {
    handle = await open(temporary, "wx", 0o600);
    await handle.writeFile(contents, "utf8");
    await handle.sync();
    await handle.close();
    handle = undefined;
    if (force) await rename(temporary, destination);
    else await link(temporary, destination);
  } catch (error) {
    const code = error !== null && typeof error === "object" && "code" in error ? error.code : undefined;
    failure = !force && code === "EEXIST"
      ? new WebhookLabError("REPORT_EXISTS", "Report destination already exists; pass --force to replace it")
      : new WebhookLabError("REPORT_WRITE_FAILED", "Could not write the report file safely");
  }
  if (handle !== undefined) {
    try { await handle.close(); } catch { failure ??= new WebhookLabError("REPORT_CLEANUP_FAILED", "Could not close the temporary report file"); }
  }
  try { await unlink(temporary); } catch (error) {
    if (!(error !== null && typeof error === "object" && "code" in error && error.code === "ENOENT")) failure ??= new WebhookLabError("REPORT_CLEANUP_FAILED", "Could not remove the temporary report file");
  }
  if (failure !== undefined) throw failure;
}

export function displayPath(path: string, cwd: string): string {
  const relativePath = relative(cwd, path);
  return toPosix(isAbsolute(path) ? relativePath || "." : path);
}
