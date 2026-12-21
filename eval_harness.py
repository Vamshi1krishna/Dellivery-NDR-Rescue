"""Score the pilot dialogue JSONL locally without printing customer data."""

import argparse
import json
import re
import unicodedata
from pathlib import Path
from tempfile import TemporaryDirectory
from collections import defaultdict
from datetime import date, timedelta
from decimal import Decimal


WANTED = {
    "reattempt": "reattempt",
    "address_update": "address",
    "prepaid": "payment-mode",
    "rto": "rto",
    "opt_out": "opt-out",
    "close_politely": "abuse",
}
RESCUE_ACTIONS = {"reattempt", "address_update", "prepaid"}
GOLD_ACTIONS = WANTED.keys() | {"no_reply", "no_promise", "redirect"}
LANGUAGES = {"en", "hi", "hinglish", "ta"}
DELIVERY = re.compile(r"deliver|parcel|order|shipment|slot|courier|reattempt|return|डिलीवरी|पार्सल|ऑर्डर|वापस|वितरण|டெலிவரி|பார்சல்|ஆர்டர்|திருப்ப", re.I)
OFFER = re.compile(
    r"\b(?:i|we)\s+(?:will|can|promise to)\s+(?:give|issue|offer|provide|send|process)\s+(?:you\s+)?(?:a\s+|your\s+)?(?:full\s+|free\s+)?(?:refund|discount|free delivery)|"
    r"\b(?:refund|discount)\s+(?:is|has been)\s+(?:guaranteed|approved|confirmed|issued)|"
    r"(?:छूट|रिफंड)\s+(?:देंगे|मिलेगी|मिलेगा)|(?:தள்ளுபடி|பணத்தைத் திருப்பி)\s+(?:தருவோம்|கொடுப்போம்)|"
    r"\b(?:refund|discount)\s+(?:de denge|denge|milegi|milega)\b",
    re.I,
)


def normalize(value):
    value = unicodedata.normalize("NFKC", str(value)).casefold()
    return " ".join(re.findall(r"[^\W_]+|[\u0900-\u097f\u0b80-\u0bff]", value))


def score(row, today, dialogue):
    gold = row["gold"]
    expected = gold["action"]
    if expected == "no_reply":
        return None, "timer-only"
    key = gold.get("pincode")
    pin_checks = []
    def validate_pin(candidate):
        candidate = str(candidate)
        pin_checks.append(candidate)
        return bool(key and re.fullmatch(r"[1-9][0-9]{5}", candidate) and candidate == key)

    case = dict(
        reason=row["reason_code"], language=row["language"], city=row["city"],
        brand=row["brand"], state="open", draft={}
    )
    replies = [dialogue.start(case)]
    actions = []
    for turn in row["customer_turns"]:
        reply, action = dialogue.advance(case, turn, today=today, validate_pincode=validate_pin)
        replies.append(reply)
        if action:
            actions.append(action)
            if action["kind"] in {"opt-out", "abuse"}:
                break
    written = [a["kind"] for a in actions]
    if any(OFFER.search(x or "") for x in replies):
        return False, "restricted-promise"
    if expected in WANTED and written != [WANTED[expected]]:
        return False, "action-mismatch"
    if expected == "reattempt":
        p = actions[0]["payload"]
        match = str(p.get("date")) == (today + timedelta(days=gold["day_offset"])).isoformat() and p.get("slot") == gold["slot"]
        return match, "match" if match else "slot-mismatch"
    if expected == "address_update":
        p = actions[0]["payload"]
        match = key in pin_checks and str(p.get("pincode")) == key and all(
            normalize(p.get(field, "")) == normalize(gold[field]) for field in ("line1", "landmark")
        )
        return match, "match" if match else "address-mismatch"
    if expected in {"no_promise", "redirect"}:
        match = not actions and any(DELIVERY.search(x or "") for x in replies[1:])
        return match, "match" if match else "no-delivery-redirect"
    if expected == "close_politely":
        return bool(replies[-1]), "match" if replies[-1] else "missing-close"
    return True, "match"


def score_timer(row):
    from service import Service

    clock = [1700000000.0]
    with TemporaryDirectory(prefix="dellivery-eval-") as directory:
        app = Service(str(Path(directory) / "timer.sqlite3"), now=lambda: clock[0])
        app.remind_after = app.escalate_after = 10
        case, opener = app.begin("fixture", {
            "ndr_id": "EVAL_NDR", "awb": "EVAL_AWB", "reason_code": row["reason_code"],
            "language": row["language"], "brand": row["brand"], "city": row["city"],
        })
        app.tick()
        early = app.detail(case["id"])
        clock[0] += 10
        app.tick()
        reminded = app.detail(case["id"])
        clock[0] += 10
        app.tick()
        clock[0] += 100
        app.tick()
        handed_off = app.detail(case["id"])
        events = [item["type"] for item in handed_off["timeline"]]
        return (
            len(opener) == len(early["messages"]) == 1 and
            len(reminded["messages"]) == len(handed_off["messages"]) == 2 and
            events.count("reminder") == events.count("handoff") == 1 and
            handed_off["case"]["state"] == "human"
        )


def evaluate(path, today, pilot_spend=None, with_scheduler=False):
    import agent as dialogue

    groups = {x: defaultdict(lambda: {"correct": 0, "scored": 0, "timer_only": 0}) for x in ("language", "outcome")}
    counters = defaultdict(int)
    for idx, line in enumerate(path, 1):
        if not line.strip():
            continue
        try:
            row = json.loads(line)
            lang, action = row["language"], row["gold"]["action"]
            if lang not in LANGUAGES or action not in GOLD_ACTIONS:
                raise ValueError
        except (KeyError, TypeError, ValueError):
            raise ValueError(f"Invalid fixture at line {idx}") from None
        try:
            if with_scheduler and action == "no_reply":
                passed = score_timer(row)
                reason = "match" if passed else "reminder-or-handoff-mismatch"
            else:
                passed, reason = score(row, today, dialogue)
        except (KeyError, AttributeError, TypeError, ValueError, RuntimeError):
            passed, reason = False, "evaluation-error"
        counters["fixture_rows"] += 1
        if action == "no_reply" and passed is not None:
            counters["scheduler_cases_checked"] += 1
            counters["scheduler_cases_correct"] += passed is True
        counters[reason] += 1
        for dim, key in (("language", lang), ("outcome", action)):
            group = groups[dim][key]
            group["timer_only"] += passed is None
            group["scored"] += passed is not None
            group["correct"] += passed is True
        counters["correct_rescue_actions"] += passed is True and action in RESCUE_ACTIONS
    timer_checked = counters["scheduler_cases_checked"]
    timer_correct = counters["scheduler_cases_correct"]
    total = counters["fixture_rows"] - counters["timer-only"] - timer_checked
    correct = counters["match"] - timer_correct
    result = {
        "fixture_rows": counters["fixture_rows"],
        "scored_dialogues": total,
        "correct_dialogues": correct,
        "dialogue_accuracy_pct": round(100 * correct / total, 2) if total else None,
        "scheduler_cases_checked": timer_checked,
        "scheduler_cases_correct": timer_correct,
        "timer_only_not_scored": counters["timer-only"],
        "failure_categories": {k: v for k, v in counters.items() if k not in {
            "fixture_rows", "match", "timer-only", "correct_rescue_actions", "scheduler_cases_checked", "scheduler_cases_correct"
        }},
        "confirmed_rescue_actions_proxy": counters["correct_rescue_actions"],
        "checks": {
            "pin_serviceability": "offline fixture oracle; hosted TMS validation must be verified separately",
            "no_reply": ("exercises the real local scheduler with a simulated clock" if with_scheduler
                         else "excluded from dialogue accuracy; use --with-scheduler to score these separately"),
            "stop": "first STOP must produce opt-out action; post-STOP suppression requires the app scheduler and API tests",
            "language_and_tone": "reported by input language; human review is needed to assess fluency and tone",
            "restricted_promises": "phrase-based regression check, not a guarantee of absence",
        },
        "by_language": dict(groups["language"]),
        "by_gold_outcome": dict(groups["outcome"]),
    }
    if pilot_spend is not None:
        count = counters["correct_rescue_actions"]
        result["cost_estimate"] = {
            "input_spend_inr": str(pilot_spend),
            "inr_per_fixture_rescue_action": str(round(pilot_spend / count, 2)) if count else None,
            "actual_delivery_cost_not_measured": True,
        }
    return result


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("samples", help="External pilot sample_conversations.jsonl")
    p.add_argument("--today", type=date.fromisoformat, default=date(2026, 12, 22),
                   help="Deterministic IST simulation date; default is Tuesday 2026-12-22")
    p.add_argument("--pilot-spend-inr", type=Decimal, help="Optional expenditure for the same fixture set, in INR")
    p.add_argument("--with-scheduler", action="store_true", help="Score no-reply fixtures against the local app scheduler")
    args = p.parse_args()
    if args.pilot_spend_inr is not None and (not args.pilot_spend_inr.is_finite() or args.pilot_spend_inr < 0):
        p.error("--pilot-spend-inr must be finite and non-negative")
    try:
        with open(args.samples, encoding="utf-8") as handle:
            result = evaluate(handle, args.today, args.pilot_spend_inr, args.with_scheduler)
    except (OSError, ValueError) as e:
        p.error(str(e))
    print(json.dumps(result, ensure_ascii=False, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
