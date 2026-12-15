import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

/** Return an error message when the approved version, tag ref, and package version disagree. */
export function releaseRefError(inputVersion, gitRef, packageVersion) {
  if (typeof inputVersion !== "string" || !SEMVER.test(inputVersion)) return "Release version must be an exact semantic version";
  if (inputVersion !== packageVersion) return `Release version ${inputVersion} does not match packages/webhooklab/package.json (${packageVersion})`;
  if (gitRef !== `refs/tags/v${inputVersion}`) return `Workflow must be dispatched from tag v${inputVersion}`;
  return undefined;
}

export function packageVersion(root = resolve(import.meta.dirname, "..")) {
  return JSON.parse(readFileSync(resolve(root, "packages/webhooklab/package.json"), "utf8")).version;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const error = releaseRefError(process.env.INPUT_VERSION, process.env.GIT_REF, packageVersion());
  if (error !== undefined) {
    process.stderr.write(`${error}\n`);
    process.exitCode = 1;
  } else process.stdout.write(`Release ${process.env.INPUT_VERSION} matches its tag and package version.\n`);
}
