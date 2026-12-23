# Dellivery NDR Rescue Desk

A multilingual rescue workflow for failed cash-on-delivery deliveries. Customers can confirm a delivery slot, correct an address, switch to prepaid, or decline the order. Confirmed outcomes are written to the TMS and shown in a shipment timeline.

[Open the demo](https://dellivery-ndr-rescue-ruddy.vercel.app/)

[Open the live operations desk](https://dellivery-ndr-rescue-ruddy.vercel.app/ops)

## Why it is useful

| Capability | Evidence |
| --- | --- |
| English, Hindi, Hinglish and Tamil dialogue | 300/300 supplied sample outcomes matched by the local evaluation harness |
| Safe recovery after an uncertain TMS response | Durable outbox, shipment reconciliation and stable idempotency keys |
| Customer privacy | Encrypted records, masked operator messages and categorical model inputs |
| Visible sample evaluation | The dashboard shows 300/300 supplied outcomes, 183 rescue actions and the labelled ₹1.23 illustrative cost model |

The supplied conversations are a templated sample. A confirmed rescue action does not prove a shipment was delivered. The cost illustration and evaluation limits are in [docs/evaluation.md](docs/evaluation.md).

## Evaluation checklist and proof

| Checklist area | Points | Proof |
| --- | ---: | --- |
| Discovery and scope | 10 | [Discovery note](docs/discovery.md) |
| TMS integration | 15 | [TMS client](src/tms.js), [agent tests](test/agent.test.js), [pagination and write recovery tests](test/hardening.test.js) |
| Conversation agent | 20 | [Language and edge cases](src/language.js), [multilingual tests](test/conversation-edge-cases.test.js), [300-case evaluation](docs/evaluation.md) |
| Write-back and timeline | 15 | [Durable actions](src/agent.js), [outcome tracking](src/outcomes.js), [hosted lost-write test](test/hosted-eval.test.js) |
| Ops console | 15 | [Console UI](public/app.js), [UI tests](test/ui.test.js), [live workspace](https://dellivery-ndr-rescue-ruddy.vercel.app/ops) |
| Safety | 10 | [PII masking](src/privacy.js), [hosted access controls](src/hosted-eval.js), [security tests](test/security.test.js) |
| Engineering | 15 | [Build and run](package.json), [deployment container](Dockerfile), [complete automated suite](test/) |
| Bonus | +30 | [Visible sample evaluation panel](public/index.html), [evaluation and cost calculation](docs/evaluation.md), [outcome tests](test/hardening.test.js) |

## Demo walkthrough

Use the synthetic workspace at the live demo or run it locally. Follow this sequence so the conversation, transport write and safety controls are visible in order.

1. Open a synthetic shipment and use customer chat. Try `kal morning bhej do` and confirm the proposed time with `haan ji`.
2. Reopen the shipment timeline and check the single re-attempt write and confirmation event.
3. Run `node --test test/hardening.test.js test/hosted-eval.test.js` to replay the lost-response case. The mock TMS applies the write and drops its response. Recovery reads the TMS state and does not duplicate the action.
4. Send `STOP` in a separate synthetic chat. Inspect an operator message containing contact or address details and confirm the masked view. Run `node --test test/privacy-erasure.test.js test/security.test.js` for opt-out and privacy checks.
5. Review the labelled sample evaluation panel. Its 300/300 score and ₹1.23 cost are based on the supplied conversations and an assumed ₹0.75 contact cost. They are not live shipment outcomes. Delivery and RTO metrics appear only when the connected TMS provides observed statuses.

## Run locally

Requires Node.js 24.

```sh
npm ci
npm start
```

Open `http://localhost:3000`. The local workspace uses six synthetic shipments and a local TMS. No external service or API key is needed for the demo. The app loads `.env` from the current directory. Copy `.env.example` for local settings and keep the file private. Runtime records and the development key are stored under `.data/`, which is excluded from Git.

Run checks from the project root.

```sh
npm test
npm run eval -- /path/to/sample_conversations.jsonl
npm run audit:release
```

The private pilot pack is not part of the repository. The evaluation command does not print conversation text. For the live sandbox smoke test, `npm run smoke:live` creates a fresh synthetic tenant and performs writes against that tenant.

## Architecture

```mermaid
flowchart LR
  TMS["Paginated TMS NDR feed"] --> Poller["Poller and rate budget"]
  Poller --> Agent["Conversation policy"]
  Agent <--> Chat["Customer web chat or signed gateway"]
  Agent --> Outbox["Durable write queue"]
  Outbox --> TMS
  Agent --> EncryptedStore["Encrypted conversation store"]
  EncryptedStore --> Ops["Protected operations workspace"]
  TMS --> Outcomes["Delivery outcome monitor"]
  Outcomes --> Ops
```

The local policy recognizes intents, dates, slots and address fields. It validates pincodes and re-checks proposals before writing. It asks for clarification and hands off after repeated unclear turns. Optional standalone model arbitration receives bounded categorical features and falls back to the local policy on invalid or unavailable responses.

The TMS client applies rate limits and exponential backoff to safe reads. A write is checkpointed before dispatch. If the response is ambiguous, the system checks shipment state before reusing the same idempotency key. Polling resumes from a saved page and deduplicates shipments.

The hosted evaluation hook uses an expiring, signed, channel-specific capability. A conversation ID by itself cannot submit customer text. Evaluation cases are isolated from the operator queue and metrics. Hosted customer routes and operations require their respective capabilities or credentials.

## Operations and safety

The operations workspace supports search and filters, a conversation and event timeline, metrics, and takeover controls that pause or resume automation. An authorized operator can copy a short-lived customer-chat link for the intended customer. Polled customer conversations require that customer channel for messages and TMS actions. Operators cannot impersonate a customer through the hosted workspace. Synthetic demo cases remain available for a complete interaction.

Operator-visible chat text is masked for phone numbers, email addresses, pincodes, links and address details. Application logs record fixed event categories and measurements without customer text. Optional model requests use categorical features instead of raw messages. Records at rest are encrypted. The agent does not promise refunds, discounts or free delivery. STOP suppresses outreach and queues a TMS opt-out.

Delivery outcomes are checked after the configured observation window. The dashboard distinguishes confirmed rescue actions from delivered outcomes and shows observation coverage. Metrics need a cohort and baseline agreed with the transport team before they can support a pilot-impact claim.

## Hosted setup

The public landing page uses synthetic shipments. The protected live workspace and evaluation hooks have independent feature flags. `ENABLE_LIVE_WORKSPACE=true` enables hosted operations, chat and maintenance routes. `ENABLE_EVAL_HOOKS=true` enables the automated evaluation contract. Keep evaluation hooks disabled outside the evaluator window unless they are required for submission testing. Both paths have rate limits and evaluation cases stay out of the live queue.

Vercel requires a private Blob store, a stable 32-byte `DESK_DEMO_KEY`, `EVAL_DATA_KEY`, an `OPS_LIVE_TOKEN` of at least 16 characters and `CRON_SECRET`. Configure `TMS_API_KEY` and `ENABLE_TMS_POLL=true` only when ingesting the sandbox feed. `ENABLE_TMS_POLL` needs a TMS key with the required read and write permissions. Set `PUBLIC_BASE_URL`, `CHANNEL_WEBHOOK_URL` and `CHANNEL_WEBHOOK_SECRET` only when a trusted HTTPS gateway is connected.

The standalone server needs a stable `DATA_KEY`, an `OPS_TOKEN` of at least 16 characters, and a writable `/data` volume. Keep credentials, local databases, customer records and the pilot pack outside source control. See [deployment and security notes](docs/launch-security.md) before connecting a real channel or tenant.

## References

- [Discovery and pilot targets](docs/discovery.md)
- [Evaluation results and cost calculation](docs/evaluation.md)
- [Architecture and data flow](ARCHITECTURE.md)
- [Hardening assessment](docs/assessment.md)
- [Public privacy notice](public/privacy.html)
- [Terms](public/terms.html)

