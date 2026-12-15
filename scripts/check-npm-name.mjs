import { packageVersion } from "./validate-release-ref.mjs";

const packageName = "webhooklab";
const version = packageVersion();
const response = await fetch(`https://registry.npmjs.org/${encodeURIComponent(packageName)}`, { redirect: "error" });
if (response.status === 404) {
  process.stdout.write(`npm package name ${packageName} is currently unclaimed; registry availability is not a reservation.\n`);
} else if (response.status === 200) {
  const metadata = await response.json();
  if (metadata === null || typeof metadata !== "object" || !("versions" in metadata) || metadata.versions === null || typeof metadata.versions !== "object") {
    throw new Error("npm registry returned invalid package metadata");
  }
  if (Object.hasOwn(metadata.versions, version)) throw new Error(`npm package ${packageName}@${version} already exists; refusing to publish the same version`);
  process.stdout.write(`npm package name ${packageName} is registered; version ${version} is not published.\n`);
} else {
  throw new Error(`npm registry check failed with HTTP ${response.status}`);
}
