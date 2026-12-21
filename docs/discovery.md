# Dellivery NDR rescue pilot — discovery note

**Problem.** About 18% of cash-on-delivery (COD) orders fail on the first delivery attempt. The 40-person desk in Gurugram works a spreadsheet and calls customers by hand; it currently reaches roughly 35%, often after the courier has already marked the parcel for return. A return-to-origin (RTO) costs a brand ₹150–₹200 in two-way freight. The pilot should reach customers early enough to recover a delivery, not just move work from the phone to a chat queue.

**Users and current workflow**

| User | Current job and pilot need |
| --- | --- |
| Customer | Explain an unavailable time, bad address, COD issue, or unfamiliar order. Get one clear question in their language, confirm their choice, and stop messages at will. |
| NDR desk lead and agents | Work spreadsheet and telephone queues, record answers, and handle exceptions. Need a live queue, full event history, takeover, and one clear owner per conversation. |
| Courier / TMS team | Receive the verified slot and address in the transport system for the next run. Duplicate re-attempts penalize couriers. |
| Ops leadership / brands | Lower avoidable returns, measure successful deliveries and cost to rescue, and prevent unauthorized customer promises. |

**Pilot workflow.** Reconcile open NDRs by polling the TMS (webhooks can be missed). Deduplicate by NDR identity and tenant. Start a language-appropriate chat by failure reason, capture a proposed action, read it back, and write only after explicit customer confirmation. For wrong addresses, collect the house/flat and street, landmark, and serviceable pincode. Apply TMS rules for IST dates and slots. A prepaid selection instructs the TMS to send its own payment link; it is not a payment or proof of delivery. A customer who insists they did not order or refuses can confirm return without argument. Close abuse politely without inferring refusal. On silence, send one reminder, then hand off to the desk. STOP opts the customer out, not into an RTO. Human takeover stops automated replies and reminders.

**Scope.** Pilot-brand COD, four customer languages (English, Hindi, Hinglish, Tamil), WhatsApp-style web chat, TMS sandbox, and ops queue. Include reschedule, address correction, prepaid switch, confirmed refusal, STOP, and escalation. Exclude live WhatsApp onboarding, courier routing, billing/refunds, payment processing, address geocoding, mandate exceptions, and claims that the pilot reduced real RTO before delivery is measured.

**Measurement (four-week pilot unless noted)**

| Metric | Definition / target |
| --- | --- |
| RTO rate | Confirmed returns ÷ matured, eligible pilot-brand NDR shipments. Compare like-for-like cohorts; target below 24% vs 31% baseline, with brand/courier/first-attempt mix reported separately. |
| Re-attempt success | Delivered shipments ÷ completed re-attempts; target above 70%. An appointment alone is not a successful delivery. |
| First outreach | Minutes from failed attempt to first outbound message; target within 30 minutes. Separate queued chat from delivery receipts on a live channel. |
| Resolution time | Time from case opened to confirmed outcome; target median under 2 hours. Report unresolved queue age separately. |
| Rescue and unit economics | Console counts confirmed rescue actions as a proxy; count real rescues only when TMS shows delivery after intervention. Divide measured incremental cost (channel, compute, ops time) by delivered rescues; report ₹10 as the finance review threshold, not as measured savings. |

**Primary risks and controls**

- **Flaky TMS:** honor the 30 requests/minute/key envelope, paginate, retry transient failures with backoff, and persist one idempotency key per confirmed logical write before sending it. A missing write response is not proof of failure; replay the same key, never a fresh booking.
- **Wrong intent or slot:** require explicit confirmation and validate serviceability and IST dates (today through +3, no Sundays). Route uncertainty and unusual cases to people rather than inventing a decision.
- **PII and customer trust:** never publish raw pilot rows or credentials. Keep contact/address data out of external AI and log streams; protect ops access, limit chat links to the intended case, stop outreach on opt-out and do not promise refunds, discounts, or free delivery.
- **Automation vs desk race:** give each case one active owner, serialize state changes, and show the command and result in the case timeline. Expose pending writes to the desk.

**Five-day cut:** Day 1 map workflows and validate TMS and sample contracts; Day 2 ingest and build durable writes; Day 3 implement multilingual resolution, STOP and reminders; Day 4 build ops takeover and evaluate fixture dialogue plus fault tests; Day 5 demo with the desk and agree on live-channel credentials, access, rollback and the measurement cohort before enabling real sends.
