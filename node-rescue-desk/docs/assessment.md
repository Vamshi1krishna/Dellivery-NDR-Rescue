# Hardening assessment

## Findings and changes

| Area | Finding | Implemented response |
| --- | --- | --- |
| TMS | A lost write response could trigger a blind retry. | Persist actions first, reconcile the shipment before retrying, and retain a stable idempotency key. Serialize actions for the same shipment. |
| Opt-out | STOP could wait behind a slow TMS request or leave older actions queued. | Suppress contact immediately, queue the opt-out durably, cancel undispatched actions and reconcile uncertain writes without resending. Check suppression again just before dispatch. |
| Channel | A failed inbound acknowledgement could lose or duplicate a customer turn. | Store signed events in an encrypted inbox, retry them and deduplicate handled turns. Suppress queued outbound messages after STOP. |
| Polling | A failed page could restart the entire feed. | Persist the next page only after the current page is durable. Resume after interruption. |
| Conversation | Negated requests and stale proposals could lead to an incorrect action. | Invalidate withdrawn or unrelated proposals, clarify conflicting requests, and confirm corrected addresses and slots. |
| Privacy | Hosting without protected secrets or an operator token could expose the desk. | Require both in production, reject unexpected hosts for the unauthenticated loopback demo, and keep model prompts categorical. |
| Measurement | A rescue action does not establish delivery or avoided RTO. | Monitor unique polled shipments for recognized delivery and RTO statuses. Show observed rates and coverage separately from action-based rescue percentage. |

## Verification

- The automated suite covers lost writes, concurrent STOP, encrypted inbox recovery, model payloads, pagination recovery, address correction, outcome coverage and the HTTP hooks.
- The local evaluation uses the supplied 300 conversations. The deterministic policy matched 300 gold outcomes on this templated sample.
- The live sandbox smoke test passed re-attempt, address, prepaid, RTO and opt-out scenarios using synthetic shipments.
- Release auditing excludes runtime files, private pilot data and credentials. Review the manifest before uploading a release.

## Pilot limits

The live messaging gateway, production access controls and customer consent process require deployment configuration. TMS status vocabulary and delivery coverage need validation with the transport team. Observed rates may be biased while outcomes are pending. The 30-request-per-minute quota limits contact verification and outcome polling throughput. A higher quota or bulk status endpoint may be needed to meet the 30-minute contact target at full volume.

The sample evaluation uses fixed dates and simulated serviceability. It does not measure real-world delivery lift or prove robustness to arbitrary language. Review live conversations with operators and compare a matched cohort over four weeks.
