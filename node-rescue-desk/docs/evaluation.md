# Evaluation

The supplied 300-conversation pack was run locally with the deterministic policy and a simulated TMS. Each case was checked against its gold action. Re-attempt dates and slots, address fields, and rejection of malformed pincodes were checked when applicable.

| Outcome | Correct | Total |
| --- | ---: | ---: |
| Address update | 55 | 55 |
| Re-attempt | 97 | 97 |
| No reply | 21 | 21 |
| RTO | 26 | 26 |
| Opt-out | 15 | 15 |
| Close politely | 20 | 20 |
| Prepaid | 31 | 31 |
| Redirect | 18 | 18 |
| Decline a promise | 17 | 17 |
| **Total** | **300** | **300** |

These are results on the supplied, relatively templated sample. The harness uses a fixed Monday in IST and a local serviceability check. It does not establish real-world delivery success or model accuracy.

The latest local run produced 183 confirmed rescue actions. For an illustrative total cost of ₹137.25, the cost per rescue action is ₹137.25 / 183 = **₹0.75**. Replace the assumed cost with measured channel, model and infrastructure costs. A confirmed action can still end in RTO.

Run the harness with the private sample file from the pilot pack.

~~~sh
npm run eval -- /path/to/sample_conversations.jsonl
~~~

Set `EVAL_COST_INR` to the total measured or estimated cost of the run to calculate cost per rescue action. For example, in PowerShell run `$env:EVAL_COST_INR='137.25'; npm run eval -- /path/to/sample_conversations.jsonl`. The harness reports failures by sample ID and does not print customer text.

The test suite also checks lost-write recovery, idempotency, opt-out suppression, reminders, pincode validation, access to encrypted data, and the HTTP evaluation hooks. The optional live smoke test creates a fresh sandbox tenant and synthetic shipments.

~~~sh
npm run smoke:live
~~~
