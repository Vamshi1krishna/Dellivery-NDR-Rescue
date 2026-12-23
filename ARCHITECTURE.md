# Architecture

## Components

| Component | Responsibility | Main modules |
| --- | --- | --- |
| TMS client | Paginated reads, serviceability checks, rate limiting, retries and write reconciliation | `src/tms.js`, `src/poller.js` |
| Conversation policy | Language detection, intent and slot extraction, safety checks, confirmations and handoff | `src/language.js`, `src/agent.js` |
| Customer channel | Short-lived chat capabilities and signed gateway delivery and receipts | `src/chat-capability.js`, `src/gateway.js`, `src/hosted-routes.js` |
| Durable conversation store | Encrypted messages and tenant data, event timeline and action outbox | `src/store.js` |
| Hosted workspace | Isolated evaluation hooks, protected operator routes and sharded live index | `src/hosted-eval.js`, `src/workspace-index.js`, `src/operator-session.js` |
| Outcome measurement | TMS status observation with delivered, RTO and unknown states | `src/outcomes.js` |
| Privacy and abuse controls | Masked operator views, keyed rate limits and trusted-proxy address handling | `src/privacy.js`, `src/request-guard.js`, `src/client-address.js` |

## Data flow

1. The poller reads NDR pages through the TMS client. It checkpoints the current page and offset and deduplicates by tenant and NDR ID.
2. The policy builds a bounded conversation from the reason code. It detects language from the customer turn, extracts structured fields and asks for missing information. Address changes require a valid, serviceable pincode. Re-attempt dates and slots are checked again at confirmation and before dispatch.
3. A customer receives an expiring chat capability or a message from a configured signed gateway. An operator can pause or resume automation. Hosted operator actions cannot impersonate a customer or commit a polled TMS write without a customer channel turn.
4. The policy checkpoints the operation before sending it. An ambiguous response leaves the action pending. Recovery reads shipment state and reconciles an already-applied write before retrying with the same idempotency key.
5. Successful actions and customer events appear in the shipment timeline. A separate monitor checks delivery outcomes and reports the observed sample and coverage.

## Hosted boundaries

The evaluation hook and live operations workspace use independent feature flags. Evaluation requests create `eval` records, use a capability scoped to the evaluation channel and do not contribute to operator queue data or metrics. The live workspace contains only `poll` records. Raw conversation IDs do not authorize customer messages. Chat capabilities are HMAC-authenticated, expire after 24 hours and are rate limited.

Customer message text, addresses and tenant credentials are encrypted in durable storage. The operator API masks message content before returning it. Logs contain fixed event names and numeric measurements rather than customer text. The optional standalone model receives categorical features without raw messages.

## Local development and verification

The standalone application uses an encrypted SQLite store and a synthetic TMS implementation. Vercel uses private Blob storage for snapshots, rate counters, operator sessions and the sharded index. The project requires stable deployment secrets so restarts preserve protected state.

Run `npm test` for parser, privacy, write recovery, route authentication, interface and workspace-capacity tests. Run `npm run eval -- /path/to/sample_conversations.jsonl` to compare actions and structured fields with the supplied sample gold labels. The sample pack stays outside the repository.
