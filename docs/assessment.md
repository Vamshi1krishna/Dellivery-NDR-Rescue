# Assessment and verification

## Issues addressed

| Issue | Change | Evidence |
| --- | --- | --- |
| Natural opt-outs, confirmations and mixed intent were missed | Added bounded English, Hinglish, Hindi and Tamil patterns. A stop request combined with a delivery slot asks the customer to choose first. | `test/conversation-edge-cases.test.js` |
| Return language, weekdays, clock times and address landmarks were misread | Added return-to-origin language, weekday and clock parsing, normalized address input, and near/opposite/beside/behind landmark extraction. | `test/conversation-edge-cases.test.js`, `test/agent.test.js` |
| Stale slot proposals could be confirmed | Revalidate choices before the durable write and again when dispatching pending work. | `test/hardening.test.js`, `test/agent.test.js` |
| Bare conversation IDs could submit customer turns | Require an expiring signed capability scoped to the evaluation or customer channel. Hosted service calls reject a bare ID. Evaluation records never enter live queue or KPI data. | `test/security.test.js`, `test/hosted-eval.test.js`, `test/http.test.js` |
| Operator views exposed private details | Mask phone numbers, email, pincodes, links and address text at the operator response boundary. Logs omit message content and model requests use categorical features. | `test/conversation-edge-cases.test.js`, `test/hardening.test.js` |
| Workspace index stopped growing at one large blob | Replaced the single-object index with compare-and-swap sharding and tested 5,200 synthetic poll records. | `test/workspace-index.test.js` |
| Ticket selection waited for remote detail reads | Queue summaries render immediately, recent details are reused, and detail refreshes run without blocking the queue. Hover and keyboard focus start a short-delay prefetch capped at two active requests. | `test/ui.test.js` |
| Feature gating took the workspace down with evaluation hooks | The live workspace and evaluation APIs have independent feature flags. | `test/security.test.js` |
| Lost responses, retries and duplicate actions | Persist the write intent, reconcile shipment state and reuse its idempotency key before any retry. | `test/hosted-eval.test.js`, `test/hardening.test.js` |

## Current results

- Automated suite passed **63 tests** on the latest complete run.
- Ticket selection and refresh stay interactive while remote detail requests remain pending. Tests also verify that prefetch stays capped while moving keyboard focus through the queue. Real hosted latency should be measured again after deployment.
- The supplied 300 conversation sample produced **300/300** gold-action matches. Details and cost assumptions are in [evaluation](evaluation.md).
- Workspace sharding retained 5,200 generated poll records while excluding legacy evaluation records.
- Live hosted sandbox smoke tests are available as scripts. A fresh post-change production deployment smoke run is still required before claiming that the updated version is live.

## Pilot limits

The sample is templated, uses a fixed test date and simulates pincode serviceability. Its score does not establish real language robustness or delivery lift. The delivery monitor needs a TMS status mapping and a measured, comparable baseline. Actual messaging, hosting and model costs are not measured here.

Before using real customer data, validate consent and channel wording, TMS status vocabulary, opt-out synchronization, access to operator credentials, the live messaging gateway, retention rules, delivery-volume capacity and on-call response. The current 30-request-per-minute upstream quota constrains polling and outcome observations at large volume.
