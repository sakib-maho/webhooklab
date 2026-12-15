# Security policy

## Reporting a vulnerability

Please do not file public issues for suspected vulnerabilities. Use [GitHub's private vulnerability reporting form](https://github.com/sakib-maho/webhooklab/security/advisories/new) to send details privately to the maintainers. Include affected versions, impact, reproduction steps, and any suggested fix. Do not include real customer payloads, signing keys, or production secrets; use synthetic values.

If private reporting is unavailable for your account, contact the repository owner through GitHub and request a private reporting channel without posting exploit details publicly.

Maintainers will acknowledge reports as soon as practical, assess impact, coordinate a fix and disclosure timeline with the reporter, and publish an advisory after a fix is available. No response-time guarantee is made while this project is maintained by volunteers.

## Threat model and secret handling

WebhookLab is a local test harness. Its main assets are application-provided signing secrets, authorization headers, cookies, local configuration, webhook payloads, and captured business state.

- Default targets are loopback-only; redirects are not followed. Remote targets require explicit opt-in.
- Signing secrets and derived signatures must not appear in logs, reports, errors, or fixtures. Reports omit request and response bodies and response headers.
- Configuration and scenario modules execute as local code with the privileges of the invoking user. Only load modules you trust.
- Local test applications and state adapters are user code. Run them with test data and least privilege.
- An opted-in remote target can receive test payloads and signature headers. Avoid real customer data and production signing keys.
- Offline tests use synthetic keys and loopback servers; no real provider credentials or endpoints are needed.

Report security issues involving secret leakage, unexpected external requests, unsafe target handling, package supply chain, or cleanup of local resources.
