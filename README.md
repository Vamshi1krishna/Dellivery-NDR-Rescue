# Dellivery · NDR Rescue Desk

Dellivery’s multilingual agent helps recover failed cash-on-delivery shipments. Customers can reschedule, fix an address, or switch to prepaid in a WhatsApp-style chat. The agent updates the TMS without duplicate bookings, and ops can take over when needed.

**Problem:** When a cash-on-delivery (COD) shipment fails, the manual call queue reaches too few customers before the parcel is returned. Each return-to-origin (RTO) costs a brand ₹150–₹200. How can the desk reach customers sooner, recover the deliveries it can, and reliably update the transport management system (TMS) without duplicating a courier stop?

**Solution:** Poll the TMS for non-delivery reports (NDRs), open a WhatsApp-style conversation in English, Hindi, Hinglish or Tamil, confirm a supported outcome, then apply it to the TMS. The ops desk can see case history and take over. See [the discovery note](docs/discovery.md) for the baseline, target metrics, risks, and pilot scope.

```text
TMS open NDR feed ── paginated polling ──> SQLite cases + timeline
                                                │
                                    WhatsApp-style web chat
                                                │
 Ops inbox <── case view / takeover ─── rules-based dialogue
                                                │
                                     explicit confirmation
                                                │
                              SQLite outbox ──> TMS write-back
```

## Run locally

Python **3.11+**, no third-party Python packages. From this directory:

```bash
python app.py
```

Open <http://127.0.0.1:8080>. To populate the queue, create a **sandbox** tenant with the [TMS sandbox docs](https://d2fx6o52qv8n2b.cloudfront.net/) and set its issued key as `TMS_API_KEY` before restarting. The app polls when the key is present. You can open the customer view from any case in Ops. For tests only, the eval endpoints can each use their own sandbox key instead.

```bash
curl -fsS -X POST 'https://d2fx6o52qv8n2b.cloudfront.net/v1/sandbox/tenants' \
  -H 'Content-Type: application/json' -d '{"name":"your-ndr-pilot"}'
```

Keep the issued key private. Do not check it into Git or paste it into screenshots. `.env.example` lists configuration; export or pass the values to the process (the app does not auto-load dotenv).

| Variable | Default | Purpose |
|---|---|---|
| `TMS_API_KEY` | unset | Sandbox key for the ops poller. |
| `ENABLE_EVAL` | `0` | Set to `1` only for the evaluation window. |
| `OPS_PASSWORD` | unset | HTTP Basic account `ops`. Choose a long unique value for hosted use. |
| `HOST`, `PORT` | `127.0.0.1`, `8080` | Bind address and port. Non-loopback requires an ops password of at least 16 characters. |
| `DB_PATH` | `./dellivery.sqlite3` | SQLite file. Hosted deployment must use a persistent disk. |
| `POLL_SECONDS` | `180` | Delay after a polling pass; a failed pass is retried on the next interval. |
| `REMINDER_SECONDS`, `ESCALATION_SECONDS` | `1800`, `1800` | Silence before one reminder, then time before handoff. |

## Reviewer deployment

Deploy the included Dockerfile to a **container host with HTTPS and persistent storage**. Use one replica, mount a volume at `/data`, and make it writable by UID 10001. Set `OPS_PASSWORD` and `TMS_API_KEY` in the host's secret settings and set `ENABLE_EVAL=1` for automated grading. The health endpoint is `GET /health`. Use a **new public GitHub repo** for source only; do not publish the pilot pack, SQLite storage, keys, chat URLs, or `.env`. Provide the deployed base URL to reviewers and disable eval afterward.

The exact eval contract is:

| Route | Request | Response |
|---|---|---|
| `POST /api/eval/conversations` | `{"awb":"…","tms_api_key":"…"}` | `{"conversation_id":"…","messages":[{"text":"…"}]}` |
| `POST /api/eval/conversations/{id}/messages` | `{"text":"…"}` | `{"messages":[{"text":"…"}]}` |

The latter waits for its synchronous write attempt. If the TMS still cannot be reached after bounded retries, it explicitly reports that confirmation is pending or not available; the durable outbox can retry without changing the key. Evaluator credentials stay in process memory. If the server restarts mid-eval, restart with the same AWB and key to re-register the credential and recover its case. The ops poller credential comes from the environment.

## Correctness and safety

- **One logical write:** Stable idempotency key scoped to tenant, NDR and action. Persisted before requests; retries after timeouts, 429 and 5xx reuse the exact key and payload. Do not claim a TMS update until it is acknowledged. Permanent write rejections are sent to ops.
- **Customer consent:** Confirm re-attempt, address, prepaid and RTO before writing. Dates use IST, today through +3, no Sundays. Address changes require a house/flat number, landmark, city and serviceable PIN. Switching to prepaid is not a receipt or successful delivery.
- **No external AI or prompt logging:** This is a deterministic multilingual intent-and-slot agent, not a generative chatbot. No customer PII goes to model providers. No request/body diagnostic logging. The customer can verify an address in their private chat; the ops transcript masks it. Pending address data is held briefly in the case/outbox and should be protected by disk encryption and retention controls in production.
- **No unwanted outreach:** STOP immediately suppresses local outreach, persists opt-out in the TMS, and sends no follow-up. One reminder only. Human takeover pauses the agent.
- **Honest measurement:** Queue metrics count opened chats, confirmed outcomes, rescue actions ÷ contacted, and median time to resolution. The rescue rate is a proxy, not delivered-after-recovery or actual RTO reduction.
- **Pilot boundary:** The sandbox web chat puts the opening message in the customer's token-protected inbox; it does not send live WhatsApp, SMS, or email invitations. A live pilot still needs a verified messaging provider, delivery receipts, stronger staff identity/roles, retention controls, and real courier delivery outcomes. No geo lookup, payments, multilingual free-form generation or brand-config UI. Language templates and parsers are bounded and benefit from independent native speaker QA.

## Verify

```bash
python -m unittest discover -s tests -v
python -m unittest test_dialogue test_agent -v
python eval_harness.py /path/to/sample_conversations.jsonl --with-scheduler
PYTHONPATH=. python tests/live_smoke.py
```

The supplied fixture harness scores structured outcome details and tests the real local timer for silent conversations. Add `--pilot-spend-inr` to calculate cost per confirmed rescue action **proxy** with a known spend; use verified deliveries for real unit economics. No pilot rows are included in this source. The live smoke test mints an isolated sandbox tenant and writes only test shipments. Local fault tests cover a lost success response, replay across restart, and no duplicate TMS reschedule.
