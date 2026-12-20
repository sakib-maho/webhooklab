# Releasing webhooklab

Only the repository owner releases. Every release goes through `.github/workflows/publish.yml`. That workflow publishes with GitHub OIDC trusted publishing and npm provenance, and it uses no npm token.

## Completed one-time bootstrap (historical reference)

**This setup was completed for the initial `1.0.0` publication. Do not repeat these steps for normal releases.** They are retained as a record of how the package and npm trusted publisher were first configured.

npm can attach a trusted publisher only to a package that already exists. The [npm trust command docs](https://docs.npmjs.com/cli/v12/commands/npm-trust) say: "The package you're configuring must already exist on the npm registry." Before the package existed, the OIDC-only workflow failed with `ENEEDAUTH`, so the owner created a placeholder package and configured the trusted publisher. The protected workflow then published `1.0.0` with provenance.

1. Enable two-factor authentication on the npm account. Check that the name is still free: `node scripts/check-npm-name.mjs`.
2. Create a placeholder package with a prerelease version. Publishing a placeholder, rather than `1.0.0` itself, means `1.0.0` can still be published by CI with provenance. Local publishes cannot carry provenance.

   ```sh
   mkdir webhooklab-bootstrap && cd webhooklab-bootstrap
   printf '{"name":"webhooklab","version":"0.0.0-bootstrap.0","description":"Name reservation for webhooklab; install 1.0.0 or later.","license":"MIT","repository":{"type":"git","url":"https://github.com/sakib-maho/webhooklab.git"}}\n' > package.json
   npm publish --access public --tag bootstrap
   ```

3. Bind the trusted publisher. The fields are case-sensitive and must match exactly. Use npm 11.15.0 or later:

   ```sh
   npm trust github webhooklab --file publish.yml --repo sakib-maho/webhooklab --env npm-publish --allow-publish
   ```

   You can do the same on npmjs.com under the package's settings: Trusted Publisher, then GitHub Actions, workflow `publish.yml`, environment `npm-publish`. npm does not validate this configuration when it is saved. A new configuration expires if it has no successful publish within 2 days, so finish step 4 within that window.
4. Publish `1.0.0` with the normal release procedure below.
5. Lock the package down:
   - Under Settings, then Publishing access, select **Require two-factor authentication and disallow tokens**.
   - Deprecate the placeholder: `npm deprecate webhooklab@0.0.0-bootstrap.0 "Placeholder; use webhooklab@1"`.
   - Remove its dist-tag: `npm dist-tag rm webhooklab bootstrap`.
   - Check that `latest` points to `1.0.0`.

## Every subsequent release

1. Merge a pull request that sets `packages/webhooklab/package.json` `version` and updates both changelogs. CI must pass.
2. Create and push a tag `v<version>` on a commit that is on `main`.
3. Run **Publish webhooklab to npm** from that tag, with `version` set to the same value.
4. Approve the `npm-publish` environment deployment as the required reviewer.

Before anything is published, the workflow checks the following and refuses to publish if any check fails:

- the version is exact semver;
- it equals the package version;
- the run's ref is `refs/tags/v<version>`;
- the tagged commit is on `main`;
- the version is not already on npm.

It installs dependencies with lifecycle scripts disabled, then runs lint, typecheck, tests, build, the soak test, and the packed-consumer check.
