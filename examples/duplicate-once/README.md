# Exactly-once duplicate example

This local app deliberately performs the side effect for every delivery while returning HTTP 200. The state assertion detects the duplicate effect after five concurrent deliveries.

Build the local CLI, start the fixture app, and run the scenario from the repository root. The secret is generated in the shell and is never written to a file or emitted by either process.

POSIX shell:

```sh
export WEBHOOKLAB_EXAMPLE_SECRET="$(node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex"))')"
node examples/duplicate-once/app.mjs > /dev/null 2>&1 &
app_pid=$!
trap 'kill "$app_pid" 2>/dev/null || true' EXIT
node packages/webhooklab/dist/cli/main.js run examples/duplicate-once/duplicate-once.webhook.mjs -c examples/duplicate-once/webhooklab.config.mjs
```

PowerShell:

```powershell
$env:WEBHOOKLAB_EXAMPLE_SECRET = node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex"))'
$app = Start-Process node -ArgumentList 'examples/duplicate-once/app.mjs' -PassThru -WindowStyle Hidden
try {
  node packages/webhooklab/dist/cli/main.js run examples/duplicate-once/duplicate-once.webhook.mjs -c examples/duplicate-once/webhooklab.config.mjs
} finally {
  Stop-Process -Id $app.Id -ErrorAction SilentlyContinue
}
```

The command is expected to exit 1 and print a failed `duplicate side effects` state assertion. All five HTTP responses are 200. This is an intentional demonstration of business-state checking, not an application failure.
