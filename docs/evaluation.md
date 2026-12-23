# Evaluation

The supplied 300-conversation sample was evaluated locally against the deterministic policy and a simulated TMS. The harness checked the gold action for every case. It also checked re-attempt date and slot, structured address values and pincode rejection where those fields applied.

| Gold action | Correct | Total |
| --- | ---: | ---: |
| Address update | 55 | 55 |
| Re-attempt | 97 | 97 |
| No reply | 21 | 21 |
| RTO | 26 | 26 |
| Opt-out | 15 | 15 |
| Polite close | 20 | 20 |
| Prepaid | 31 | 31 |
| Redirect | 18 | 18 |
| Decline a promise | 17 | 17 |
| **Overall** | **300** | **300** |

Overall sample outcome accuracy was **100%**. The run contained **183 confirmed rescue actions**. These results describe only the supplied, relatively templated sample. They do not establish real-world language performance, transport delivery success or an avoided-RTO rate. Independent edge-case tests cover Hinglish, Hindi, Tamil, common typos, weekday and clock-time choices, mixed requests, ambiguous opt-out, address landmarks and large whitespace inputs.

## Cost illustration

The project does not have measured channel, model or hosting costs for this sample. For a transparent example, assume 300 customer contacts at ₹0.75 per contact. That gives ₹225 in contact cost. Dividing by 183 confirmed rescue actions gives **₹1.23 per rescue action**. This is an assumption-based illustration, not a measured operating result. The local synthetic dashboard labels its default ₹0.75/contact assumption as a demo estimate. The hosted TMS workspace leaves cost blank until actual cost inputs are available. A rescue action may still end in RTO.

## Reproduce

Keep the pilot pack outside the repository, then run:

```sh
npm run eval -- /path/to/sample_conversations.jsonl
```

To provide an all-in cost for a run, set `EVAL_COST_INR` to the measured or assumed total. The output divides it by confirmed rescue actions. The harness reports failing sample IDs and never prints conversation text.

The automated suite separately exercises lost-response recovery, idempotency, STOP suppression, reminder scheduling, pincode validation, encrypted storage, hosted evaluation capabilities and workspace capacity. Its TMS fixtures are simulated. A live sandbox smoke test is available with `npm run smoke:live` and creates a fresh synthetic tenant.
