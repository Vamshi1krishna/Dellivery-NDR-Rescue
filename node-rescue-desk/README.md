# Dellivery NDR Rescue Desk

Recover failed cash-on-delivery shipments with a multilingual customer chat and an operations desk.
The agent confirms a slot, corrected address, prepaid switch or return before updating the TMS.
Operators can take over exceptions and inspect the shipment timeline.

**[Open the live demo](https://dellivery-ndr-rescue-ruddy.vercel.app/)**

![NDR rescue desk with synthetic shipments](docs/desk-preview.png)

## Why this stands out

| Capability | Evidence |
| --- | --- |
| English, Hindi, Hinglish and Tamil | 300/300 sample outcomes matched with the local policy and simulated TMS |
| Durable TMS writes | Reconciliation prevents duplicate actions after a lost response |
| Privacy-conscious arbitration | Optional model receives categorical features only |
| Recovery economics | 183 rescue actions; illustrative ₹137.25 / 183 = ₹0.75 per action |

The sample is templated and the cost is assumed. A rescue action can still end in RTO. See [evaluation details](docs/evaluation.md).

## Run locally

Requires Node.js 24.

~~~sh
npm ci
npm start
~~~

Open http://localhost:3000. The default workspace contains six synthetic shipments and a local TMS. Select an active shipment and open **Customer chat** to try the conversation. The desk updates as messages and TMS actions arrive. Take over a conversation to send a human reply or record a validated transport action.

No API keys or external services are needed for the demo. The local database and its encryption key are created in .data and excluded from Git.

The standalone server loads `.env` from the current working directory. Existing environment variables take precedence. Run commands from this project directory and keep `.env` private.

## Security and launch checks

Operator sign-in uses an HttpOnly, SameSite cookie with a 30-minute idle expiry and an eight-hour absolute limit. Sessions refresh near expiry and are revoked on sign-out. The configured operator secret remains available for authorized automation. Customer links grant access to one signed conversation.

Optional OpenAI arbitration runs only in the standalone server when a key and budget prices are configured. It receives categorical features, has an eight-second timeout and a 64-token output limit, and falls back to the local policy. Authorized operators can inspect daily usage at `GET /api/ops/ai-usage`.

Operators can remove chat content after pending work settles. The desk retains keyed suppression and deduplication markers. TMS records, backups and hosting logs need separate retention handling.

See [launch security and operations](docs/launch-security.md) for configuration, monitoring, rollback and remaining launch checks. The public [privacy notice](public/privacy.html) and [terms](public/terms.html) describe the current demo and workspace. Have the responsible organization review them before live use.

## Vercel submission demo

<details>
<summary>Deployment, storage and maintenance setup</summary>


The public Vercel landing page runs the desk against six synthetic shipments. Each browser carries an encrypted, authenticated snapshot of its own demo session. The reset control clears that session. The demo does not send messages or access real customer data.

The protected `/ops` workspace shows conversations started through the live hooks, including filters, takeover, timelines and customer chat links at `/live-chat/{id}`. Set `OPS_LIVE_TOKEN` to a strong secret to unlock it. The live hooks use encrypted private Vercel Blob storage, compare-and-swap leases and a checkpointed outbox. They reconcile ambiguous TMS writes before retrying. The workspace index can be rebuilt in pages using authenticated `POST /api/ops-live/reindex` with `{"cursor":null}`, then the returned cursor until it is null.

For Vercel, configure `EVAL_DATA_KEY` as a stable 32-byte hex secret, connect a private Blob store, set `ENABLE_EVAL_HOOKS=true` for the test deployment, and set `CRON_SECRET` for the maintenance schedule. The schedule checks for one reminder and later handoff after silence every 15 minutes. Scheduling may be delayed by the hosting plan. The public demo remains synthetic. Never enter real customer details in it.

Set `OPS_LIVE_TOKEN` to at least 16 characters for the protected workspace. Vercel uses private Blob storage for durable state. The standalone container uses a writable `/data` volume owned by UID and GID 10001. The evaluator supplies its own TMS key. `TMS_API_KEY` and `ENABLE_TMS_POLL=true` are needed when polling a live sandbox feed.

To ingest an actual sandbox feed, set `TMS_API_KEY` as a Vercel secret and `ENABLE_TMS_POLL=true`. The scheduled worker pages through open NDRs, checkpoints its position and shares the TMS rate budget. New cases appear in the protected workspace for an operator to share their customer chat links. The first chat open records contact. The poller processes up to 40 new cases per run and resumes on the next run. The standalone server also supports the signed messaging gateway described below.

Set `DESK_DEMO_KEY` to a stable 32-byte hex secret in Vercel. The build validates it and the function reads it from the runtime environment. No demo key is generated or bundled in the source or image. Rotating it invalidates existing demo sessions.

</details>

## Connect the sandbox

Create a tenant using the documented TMS endpoint and put its key in a local .env file. Copy .env.example as a starting point.

~~~sh
curl -X POST https://d2fx6o52qv8n2b.cloudfront.net/v1/sandbox/tenants \
  -H 'Content-Type: application/json' -d '{"name":"NDR pilot"}'
~~~

Set TMS_API_KEY to the returned api_key. The service polls open NDRs in pages of 50 and opens chats for new events. Without a messaging gateway, new chats are marked for the desk to share manually. Configure the gateway below to deliver invitations automatically.

### Test hooks

Set ENABLE_EVAL_HOOKS=true on the test deployment. The hooks use the key supplied by the test and the configured TMS base URL.

~~~http
POST /api/eval/conversations
Content-Type: application/json

{"awb":"SHIPMENT_AWB","tms_api_key":"SANDBOX_KEY"}
~~~

The response contains conversation_id and messages, each with a text field.

~~~http
POST /api/eval/conversations/{id}/messages
Content-Type: application/json

{"text":"Tomorrow evening works for me"}
~~~

The response contains messages with text fields. A complete proposal is confirmed by the customer before the TMS write. A successful write is reflected in the reply. STOP is processed immediately. Hosted turns use a bounded transport wait. If recovery takes longer, the reply says the request is being checked and the maintenance worker resumes the durable queue. The next turn can also reconcile it.

The hooks are disabled by default. Enable them only on the test deployment. On Vercel, run `node scripts/smoke-hosted.js` to verify the public hooks against fresh synthetic sandbox tenants. Set `APP_URL` to test another deployment.

## Architecture

~~~mermaid
flowchart LR
  TMS["TMS NDR feed"] --> Poll["Paginated poller"]
  Poll --> Agent["Conversation policy"]
  Agent <--> Chat["Web chat / signed gateway"]
  Agent --> Outbox["Durable write queue"]
  Outbox --> TMS
  Agent --> Store["Encrypted SQLite desk"]
  Outbox --> Store
  Store --> Ops["Operations console"]
~~~

The policy handles language selection, dates, slots, address extraction, safety and confirmation locally. It asks for clarification and hands off after repeated unclear turns. The standalone server can optionally use `OPENAI_API_KEY` to arbitrate bounded intent candidates. Hosted evaluation and demo sessions use the local policy. The model receives only categorical features and a reason code. Model outages fall back to the local policy.

The TMS client limits requests per key and retries transient reads with backoff. An ambiguous write returns to the durable queue, which checks the shipment before any retry and reuses the same idempotency key. A conflicting re-attempt goes to the desk. Polling checkpoints each completed page so an interruption resumes from the unfinished page.

## Operations

The console supports shipment search and status, reason and brand filters, conversation and timeline views, takeover, manual messages, validated TMS actions, and an activity log.

Contacted counts chat invitations sent. Resolved counts successful TMS outcomes. Rescued % is the share of resolved conversations with a re-attempt, address update or prepaid action. It is a proxy for recovery until delivery outcomes are available. Median resolve time runs from intake to the successful write.

For polled TMS shipments, the desk also shows observed RTO and re-attempt delivery rates with coverage. The outcome monitor checks unique shipments after 30 minutes, then hourly, using the background rate budget. It records recognized delivered or RTO statuses and marks unresolved observations unknown after 14 days. Rates use observed shipments only. Re-attempt success uses observed shipments with a confirmed re-attempt. These measures need a comparable baseline before reporting pilot impact.

Set COST_PER_CONTACT_INR and optionally FIXED_COST_INR to estimate cost per rescue action across the database's reporting period. The synthetic demo uses ₹0.75 per contact as an illustrative assumption. Use actual channel, model and infrastructure costs for a pilot.

### Gateway contract

Set CHANNEL_WEBHOOK_URL, CHANNEL_WEBHOOK_SECRET and PUBLIC_BASE_URL to connect a trusted messaging gateway. Outbound requests are signed with HMAC-SHA256 over the raw JSON body in X-Channel-Signature. Each request includes an Idempotency-Key and a body with event_id, conversation_id, recipient_phone, text and chat_url. The gateway must deduplicate by event_id.

For replies, the gateway sends a signed JSON body to POST /api/channel/inbound with event_id, conversation_id and text. Use the same signature scheme. Signed inbound events are stored in an encrypted inbox and retried after failures. Outbound delivery is retried from the local queue. STOP immediately suppresses contact and cancels undispatched actions. Uncertain writes are reconciled without resending after opt-out. The gateway should use HTTPS and protect phone numbers in transit and at rest.

## Deployment

~~~sh
docker build -t dellivery-ndr-rescue .
docker run --rm -p 3000:3000 -v ndr-data:/data \
  -e OPS_TOKEN=YOUR_LONG_RANDOM_TOKEN \
  -e DATA_KEY=YOUR_64_HEX_CHARACTER_KEY \
  dellivery-ndr-rescue
~~~

Use a TLS reverse proxy, a persistent encrypted volume, a stable DATA_KEY, and an access-controlled OPS_TOKEN for a hosted pilot. Production startup requires DATA_KEY and an OPS_TOKEN of at least 16 characters. Ensure existing volumes are writable by UID and GID 10001. Operations endpoints are disabled without an access token when bound outside loopback or in production. The token is entered in the console and kept in the browser session. Customer chat URLs are unguessable bearer capabilities and should be shared only with their intended customers.

Run one application instance with its persistent SQLite volume. The database provides durable operation and rate-limit state. Add a managed database, operator SSO, retention controls, delivery-status ingestion and gateway monitoring before a larger production rollout. The 30-request/minute TMS quota limits initial catch-up and outbound verification throughput. Monitor polling lag and size the pilot accordingly.

Set BRAND_CONFIG_PATH to a JSON file following config/brands.example.json to configure tone, languages and allowed actions by brand. Opt-out and safety rules remain enforced for every brand.

## Verification

~~~sh
npm test
npm run eval -- /path/to/sample_conversations.jsonl
npm run smoke:live
npm run audit:release
~~~

The live smoke test creates a fresh sandbox tenant and synthetic shipments. It makes real requests to the configured TMS sandbox. The supplied pack is intentionally excluded from the repository. See docs/discovery.md and docs/evaluation.md for the pilot scope and measured results.

See docs/assessment.md for the hardening findings, verification and remaining pilot risks. The release audit checks the exact Git-visible file set for prohibited paths and common secret patterns.

## Privacy and safety

Customer chat links carry a signed capability with a 256-bit authentication tag. The internal UUID alone cannot open a chat. Existing UUID-only links must be reissued from the desk after upgrading. Treat links as secrets and restrict access to hosting request logs. Rotate the corresponding key if a link-signing key is compromised.

Hosted public evaluation and customer routes use shared, keyed rate counters with per-source and per-conversation limits. Requests fail closed when the counter store is unavailable. Configure Vercel Firewall rate rules for additional protection against distributed traffic. The maintenance route requires an exact bearer secret of at least 16 characters.

Customer messages, addresses, tenant keys and gateway payloads are encrypted with AES-256-GCM in SQLite. In `src/agent.js`, the optional model request is built from booleans, an action list and a whitelisted reason code. It never includes raw customer text. Application error logs contain event names and categories. Audit details are encrypted in storage and visible to authorized operators. The local development key is stored under .data. Supply a protected DATA_KEY for hosting and back it up securely. Keep the database, key, pilot pack and .env out of source control.

The agent never promises refunds, discounts or free delivery. It checks serviceability, restricts re-attempts to today through three days ahead in IST, excludes Sundays, and requires a valid slot. Abuse closes the chat and off-topic requests are redirected. One reminder is sent after 15 minutes of silence, followed by a handoff after another 15 minutes. Both intervals are configurable.
