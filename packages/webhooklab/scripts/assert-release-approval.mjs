if (process.env.WEBHOOKLAB_RELEASE_APPROVED !== "true") {
  process.stderr.write("Publishing is disabled unless the protected npm-publish environment explicitly authorizes this release.\n");
  process.exitCode = 1;
}
