# Launch security and operations

## Access and data

- Keep `.env`, runtime databases, keys and pilot packs out of Git. Use separate production and development secrets. Rotate any exposed credential at its provider, then remove it from Git history with the repository owner’s approval.
- Set strong, random `OPS_TOKEN` for standalone or `OPS_LIVE_TOKEN` for hosted operations. Interactive sessions use signed HttpOnly, SameSite=Strict cookies, Secure on HTTPS. They expire after 30 minutes of inactivity or eight hours total. Signing out revokes the session. Rotating the operator secret invalidates existing sessions.
- The shared operator secret grants the full workspace. There are no customer accounts or per-operator roles. Customer links grant access to one conversation and must be treated as secrets. Add individual SSO and tenant-scoped operator authorization before a multi-organization rollout.
- Use HTTPS. Browser mutations with a session cookie require the same origin. No cross-origin API access is enabled. Gateway messages require an HMAC signature and are deduplicated.
- The operator’s **Remove chat data** action requires typed confirmation and refuses unresolved transport writes or active processing. It removes chat content and shipment identifiers from the active record and keeps keyed suppression and deduplication markers. It cannot erase TMS records, provider logs or backups. Set retention and deletion procedures with the responsible organization before handling real data.

## Optional AI and costs

- The hosted synthetic and evaluation paths use the local policy. The standalone server can use OpenAI when `OPENAI_API_KEY` is set.
- Set `AI_DAILY_BUDGET_INR`, `AI_INPUT_COST_INR_PER_MILLION` and `AI_OUTPUT_COST_INR_PER_MILLION` using current prices for `OPENAI_MODEL`. Optionally set `AI_DAILY_BUDGET_PER_TENANT_INR`, `AI_MAX_REQUESTS_PER_MINUTE` and `AI_MAX_REQUESTS_PER_CONVERSATION`. Missing or invalid prices disable provider calls.
- Reservations use conservative input bounds and the output cap. Failed or ambiguous calls retain their reservation. The authenticated usage endpoint reports requests, reported tokens and reserved INR by tenant and conversation. Budgets are UTC-day estimates for the single SQLite deployment. Multiple instances require a shared budget store.
- Configure spending limits and alerts in the provider account as well. This project has no Anthropic integration. Provider settings and actual billing remain the account owner’s responsibility.

## Operations

- `/health` reports standalone database readiness or hosted configuration readiness. The hosted check does not probe Blob or TMS connectivity. Monitor it and scheduled maintenance independently.
- Application logs record fixed component names, status and duration for failures and slow requests. Configure hosting log retention, restricted access, uptime checks and critical-error notifications for an identified on-call recipient. Use a firewall for distributed abuse protection.
- The GitHub production health workflow checks `/health` hourly. After three failed probes it opens an issue assigned to the repository owner, then closes the issue after recovery. Set `NDR_ALERT_ASSIGNEE` to change the recipient and `NDR_HEALTH_URL` to change the HTTPS health endpoint. The workflow requires GitHub Actions, issue-write permission and a default-branch copy of the workflow. Enable GitHub notifications for the assignee. The repository layout also needs the workflow in the root `.github/workflows` directory.
- Monitor TMS quota usage, pending writes, polling lag, database size, Blob usage and provider billing as traffic grows. Estimate cost from measured request volume, hosting charges, model usage and messaging fees.
- Roll back to a previously verified deployment if a release fails. Check the deployment’s matching secrets and verify `/health`, operator access and synthetic TMS flows after rollback.

## Before real launch

The public demo has no signup, customer password reset, checkout or payment collection. A prepaid action requests a TMS payment-mode update. If accounts, payments or transactional email are added, test those journeys and configure email authentication and delivery monitoring before enabling them.

Set `SUPPORT_EMAIL` to a monitored business mailbox to show the support link. Review the public privacy notice and terms with the responsible organization, including its identity, contact details, retention rules, consent and applicable law. The current notice is an implementation summary and needs that review for real customer use. See the [MeitY data protection materials](https://www.meity.gov.in/documents/act-and-policies/digital-personal-data-protection-rules-2025-gDOxUjMtQWa) for the Indian regulatory context.
