"""Human-agent handoff: when a WhatsApp conversation passes from the AI to a
person, build one concise summary so the agent never has to scroll back or
ask the traveler to repeat themselves.

The summary is a plain dict (stored as JSON on the conversation, shown in
the lead drawer, emailed to the agency). It holds what an agent needs and
nothing sensitive: no passport data, no payment details.
"""
import logging
import re
from datetime import datetime, timezone

from app.db import repository
from app.platform import wa_format

logger = logging.getLogger("trip_planner.platform.handoff")

REASONS = {
    "customer_requested": ("The customer asked to talk to a person.", "Reply to the customer and pick up from their last message."),
    "custom_proposal": ("The customer asked for a custom proposal.", "Review the trip below, then send a tailored proposal."),
    "booking_request": ("The customer wants to book and asked for an agent to complete it.", "Confirm the fare and hotel rate, then take payment and book."),
    "pricing_unavailable": ("A final price couldn't be worked out automatically.", "Check the selected flight and hotel prices and quote the customer."),
    "repeated_failures": ("The assistant failed several times in a row on this conversation.", "Reply personally and apologise for the trouble, then continue the planning."),
    "booking_change": ("The customer asked to cancel, change or refund a booking.", "Review the booking and handle the cancellation or refund directly — the assistant cannot do this."),
    "payment_issue": ("The customer reported a payment problem.", "Check the payment with the customer and the payment provider before anything else."),
    "stale_fare": ("The airline fare could not be confirmed.", "Re-check the fare with the airline before taking payment."),
}

_SECRET_LIKE = re.compile(r"\b\d{12,19}\b")  # card-number-shaped runs


def _clip(text: str, n: int = 240) -> str:
    text = _SECRET_LIKE.sub("[number]", " ".join((text or "").split()))
    return text if len(text) <= n else text[: n - 1].rstrip() + "…"


def _line_flight(flight: dict | None) -> str | None:
    if not flight:
        return None
    itineraries = flight.get("itineraries") or []
    parts = []
    if itineraries:
        parts.append(wa_format.flight_slice_line(itineraries[0]))
        segs = itineraries[0].get("segments") or []
        if segs:
            carrier = wa_format._carrier(segs[0])  # noqa: SLF001 — same formatting rules as the customer sees
            if carrier:
                parts.insert(0, carrier)
    price = wa_format.money(flight.get("currency"), flight.get("price"))
    if price:
        parts.append(price)
    return " · ".join(p for p in parts if p) or None


def _line_hotel(hotel: dict | None) -> str | None:
    if not hotel:
        return None
    price = wa_format.money(hotel.get("currency"), hotel.get("price"))
    return " · ".join(p for p in (hotel.get("name"), str(hotel.get("room_type") or "").title(), price) if p) or None


async def build_summary(conversation: dict, lead: dict | None, *, reason: str, values: dict | None = None) -> dict:
    """Builds the summary for one conversation. `values` is the planner's
    saved state (the caller passes it when it already has it)."""
    values = values or {}
    trip = values.get("trip_request") or {}
    ref = None
    version_line = None
    notes: list[str] = []
    search_id = values.get("trip_search_id")
    if search_id is not None:
        try:
            root = await repository.trip_root_id(search_id)
            found = await repository.get_trip_search(root)
            ref = (found or {}).get("public_ref")
            versions = await repository.list_trip_versions(root)
            if versions:
                latest = versions[-1]
                version_line = f"v{latest['version']}" + (f" — {latest['change_summary']}" if latest["version"] > 1 else "")
                notes = list(latest.get("notes") or [])
        except Exception:  # noqa: BLE001 — a summary without version detail is still useful
            logger.warning("handoff: could not load trip version details", exc_info=True)

    messages = []
    try:
        history = await repository.list_messages(conversation["thread_id"])
        messages = [{"role": m["role"], "text": _clip(m["content"])} for m in history[-8:] if m.get("content")]
    except Exception:  # noqa: BLE001
        logger.warning("handoff: could not load recent messages", exc_info=True)
    last_assistant = next((m["text"] for m in reversed(messages) if m["role"] == "assistant"), None)
    why, next_step = REASONS.get(reason, ("The conversation was passed to a person.", "Reply to the customer."))

    travellers = ", ".join(
        f"{trip[k]} {label}" for k, label in (("adults", "adults"), ("children", "children"), ("infants", "infants")) if trip.get(k)
    )
    dates = f"{trip.get('start_date')} to {trip.get('end_date')}" if trip.get("start_date") and trip.get("end_date") else (
        f"{trip.get('duration_days')} days" if trip.get("duration_days") else None
    )
    return {
        "reason": reason,
        "why": why,
        "recommended_action": next_step,
        "customer": {
            "name": (lead or {}).get("name") or conversation.get("contact_name"),
            "phone": conversation.get("wa_id"),
            "email": (lead or {}).get("email"),
        },
        "trip": {
            "reference": ref, "origin": trip.get("origin"), "destination": trip.get("destination"),
            "dates": dates, "travellers": travellers or None, "budget": trip.get("budget"),
            "flight": _line_flight(values.get("selected_flight")),
            "hotel": _line_hotel(values.get("selected_hotel")),
            "version": version_line, "check": notes,
        },
        "open_question": last_assistant if last_assistant and last_assistant.rstrip().endswith("?") else None,
        "failures_in_a_row": conversation.get("failure_count") or 0,
        "recent_messages": messages,
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }


def to_text(summary: dict) -> str:
    """Plain-text form (email fallback / copy-paste)."""
    c, t = summary["customer"], summary["trip"]
    lines = [f"Handoff — {summary['why']}", f"Next step: {summary['recommended_action']}", ""]
    lines.append(f"Customer: {c.get('name') or 'Unknown'} · {c.get('phone') or ''}" + (f" · {c['email']}" if c.get("email") else ""))
    if t.get("destination"):
        lines.append(f"Trip {t.get('reference') or ''}: {t.get('origin') or '?'} → {t['destination']}, {t.get('dates') or 'dates not set'}"
                     + (f", {t['travellers']}" if t.get("travellers") else ""))
    for key, label in (("flight", "Flight"), ("hotel", "Hotel"), ("version", "Version")):
        if t.get(key):
            lines.append(f"{label}: {t[key]}")
    for n in t.get("check") or []:
        lines.append(f"Check: {n}")
    if summary.get("open_question"):
        lines.append(f"Open question: {summary['open_question']}")
    lines.append("")
    lines.extend(f"{'Customer' if m['role'] == 'user' else 'Assistant'}: {m['text']}" for m in summary.get("recent_messages") or [])
    return "\n".join(lines)
