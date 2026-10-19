"""Human-in-the-loop nodes that let the traveler pick one flight and one
hotel from a short, ranked shortlist before the itinerary is drafted — so
the final plan is grounded in what they actually chose, not an arbitrary
top-of-list pick. Mirrors the interrupt()/Command pattern already used by
clarify.py and approval.py.

Always interrupts to ask whenever there's at least one real option —
including exactly one, so the traveler still sees and explicitly accepts
(or skips) it rather than it being silently pre-picked on their behalf.
Only genuinely empty results (nothing fetched at all) skip the ask, since
there's nothing to show. Every ask also offers an explicit "skip this
step" choice — the traveler may not want a flight or hotel booked through
us at all (e.g. already has one), and previously had no way to say so
short of stalling the conversation.
"""
import re
from typing import Callable

from langgraph.types import Command, interrupt

from app.agents.state import AgentState

_DURATION_RE = re.compile(r"PT(?:(\d+)H)?(?:(\d+)M)?")
_MAX_OPTIONS = 3


def _safe_float(value, default: float) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def _duration_minutes(iso: str) -> int:
    match = _DURATION_RE.match(iso or "")
    if not match:
        return 10**6  # unparsable -> treated as slowest, sorts last
    hours = int(match.group(1) or 0)
    minutes = int(match.group(2) or 0)
    return hours * 60 + minutes


def _flight_total_minutes(offer: dict) -> int:
    return sum(_duration_minutes(itin.get("duration", "")) for itin in offer.get("itineraries") or [])


def _rank(
    items: list[dict],
    *,
    key_metrics: list[tuple[str, Callable[[dict], float]]],
    limit: int = _MAX_OPTIONS,
) -> list[dict]:
    """Shared ranking core: for each (label, metric_fn) pair, finds the item
    that minimizes that metric and guarantees it's included in the result,
    then fills any remaining slots with the next cheapest-by-first-metric
    items. Every returned item gets an `option_id` (stable within this list)
    and a `labels` list of which superlatives it won."""
    if not items:
        return []

    winners: dict[str, int] = {}
    for label, metric in key_metrics:
        best_idx = min(range(len(items)), key=lambda i: metric(items[i]))
        if metric(items[best_idx]) < float("inf"):
            winners[label] = best_idx

    primary_metric = key_metrics[0][1]
    by_primary = sorted(range(len(items)), key=lambda i: primary_metric(items[i]))

    chosen: list[int] = []
    for idx in [*winners.values(), *by_primary]:
        if idx not in chosen:
            chosen.append(idx)
        if len(chosen) >= limit:
            break

    idx_to_labels: dict[int, list[str]] = {}
    for label, idx in winners.items():
        idx_to_labels.setdefault(idx, []).append(label)

    return [
        {**items[idx], "option_id": str(option_id), "labels": idx_to_labels.get(idx, [])}
        for option_id, idx in enumerate(chosen)
    ]


def flight_offers_from_result(flights_result: dict | None) -> list[dict]:
    result = flights_result or {}
    return result.get("offers") or (result.get("mock") or {}).get("offers") or []


def hotel_offers_from_result(hotels_result: dict | None) -> list[dict]:
    result = hotels_result or {}
    return result.get("hotels") or (result.get("mock") or {}).get("hotels") or []


def rank_flight_options(offers: list[dict]) -> list[dict]:
    return _rank(
        offers,
        key_metrics=[
            ("Cheapest", lambda o: _safe_float(o.get("price"), float("inf"))),
            ("Fastest", _flight_total_minutes),
        ],
    )


def rank_hotel_options(hotels: list[dict]) -> list[dict]:
    return _rank(
        hotels,
        key_metrics=[
            ("Cheapest", lambda h: _safe_float(h.get("price"), float("inf"))),
            ("Top rated", lambda h: -_safe_float(h.get("rating"), -1.0) if _safe_float(h.get("rating"), -1.0) >= 0 else float("inf")),
        ],
    )


def label_all_flight_options(offers: list[dict]) -> list[dict]:
    """Every fetched flight offer, in original order (not a curated
    top-3), each still tagged with any superlative labels it earns — used
    for the "change your pick" UI on an already-selected flight
    (approval.py), where the traveler is revisiting a decision they've
    already seen the shortlist for, not making a first pick, so showing
    everything that was actually fetched is the more useful view. The
    original order is preserved specifically so the frontend can refer to
    an option by its plain array index."""
    if not offers:
        return []
    prices = [_safe_float(o.get("price"), float("inf")) for o in offers]
    durations = [_flight_total_minutes(o) for o in offers]
    cheapest_idx = min(range(len(offers)), key=lambda i: prices[i])
    fastest_idx = min(range(len(offers)), key=lambda i: durations[i])
    result = []
    for i, offer in enumerate(offers):
        labels = []
        if i == cheapest_idx:
            labels.append("Cheapest")
        if i == fastest_idx:
            labels.append("Fastest")
        result.append({**offer, "option_id": str(i), "labels": labels})
    return result


def label_all_hotel_options(hotels: list[dict]) -> list[dict]:
    """Same idea as label_all_flight_options, for hotels."""
    if not hotels:
        return []
    prices = [_safe_float(h.get("price"), float("inf")) for h in hotels]
    ratings = [_safe_float(h.get("rating"), -1.0) for h in hotels]
    cheapest_idx = min(range(len(hotels)), key=lambda i: prices[i])
    top_rated_idx = max(range(len(hotels)), key=lambda i: ratings[i]) if any(r >= 0 for r in ratings) else None
    result = []
    for i, hotel in enumerate(hotels):
        labels = []
        if i == cheapest_idx:
            labels.append("Cheapest")
        if top_rated_idx is not None and i == top_rated_idx:
            labels.append("Top rated")
        result.append({**hotel, "option_id": str(i), "labels": labels})
    return result


def _find_option(options: list[dict], option_id) -> dict | None:
    if option_id is None:
        return None
    for opt in options:
        if opt["option_id"] == str(option_id):
            return opt
    return None


def _is_skip(decision) -> bool:
    return isinstance(decision, dict) and decision.get("skip") is True


def _trace(agent: str, summary: str) -> dict:
    return {"agent": agent, "summary": summary}


async def select_flight(state: AgentState) -> Command:
    offers = flight_offers_from_result(state.get("flights_result"))
    options = rank_flight_options(offers)

    if not options:
        return Command(goto="supervisor", update={"selected_flight": None})

    language = state.get("language", "en")
    payload = {
        "type": "flight_selection",
        "question": "أي رحلة جوية تود اختيارها؟" if language == "ar" else "Which flight would you like?",
        "options": options,
        "trip_request": state.get("trip_request", {}),
        "allow_skip": True,
    }
    decision = interrupt(payload)
    while not (_is_skip(decision) or (isinstance(decision, dict) and _find_option(options, decision.get("option_id")))):
        error = "يرجى اختيار أحد خيارات الرحلات الجوية أعلاه، أو تخطي هذه الخطوة." if language == "ar" else "Please pick one of the flight options above, or skip this step."
        payload = {**payload, "error": error}
        decision = interrupt(payload)

    if _is_skip(decision):
        return Command(
            goto="supervisor",
            update={
                "selected_flight": None,
                "agent_trace": [*state["agent_trace"], _trace("select_flight", "Traveler skipped flight selection.")],
            },
        )

    selected = _find_option(options, decision.get("option_id"))
    return Command(
        goto="supervisor",
        update={
            "selected_flight": selected,
            "agent_trace": [
                *state["agent_trace"],
                _trace("select_flight", f"Traveler picked the {selected['currency']} {selected['price']} flight."),
            ],
        },
    )


async def select_hotel(state: AgentState) -> Command:
    hotels = hotel_offers_from_result(state.get("hotels_result"))
    options = rank_hotel_options(hotels)

    if not options:
        return Command(goto="supervisor", update={"selected_hotel": None})

    language = state.get("language", "en")
    payload = {
        "type": "hotel_selection",
        "question": "أي فندق تود اختياره؟" if language == "ar" else "Which hotel would you like?",
        "options": options,
        "trip_request": state.get("trip_request", {}),
        "allow_skip": True,
    }
    decision = interrupt(payload)
    while not (_is_skip(decision) or (isinstance(decision, dict) and _find_option(options, decision.get("option_id")))):
        error = "يرجى اختيار أحد خيارات الفنادق أعلاه، أو تخطي هذه الخطوة." if language == "ar" else "Please pick one of the hotel options above, or skip this step."
        payload = {**payload, "error": error}
        decision = interrupt(payload)

    if _is_skip(decision):
        return Command(
            goto="supervisor",
            update={
                "selected_hotel": None,
                "agent_trace": [*state["agent_trace"], _trace("select_hotel", "Traveler skipped hotel selection.")],
            },
        )

    selected = _find_option(options, decision.get("option_id"))
    return Command(
        goto="supervisor",
        update={
            "selected_hotel": selected,
            "agent_trace": [
                *state["agent_trace"],
                _trace("select_hotel", f"Traveler picked {selected.get('name')}."),
            ],
        },
    )
