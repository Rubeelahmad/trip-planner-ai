"""Trip versioning: a compact snapshot of a trip each time its itinerary is
produced or changed, and a plain-language summary of what changed between
two versions (including dependent details that now need another look).

The snapshot deliberately holds identifiers and display facts only (no
passport data, no provider payloads) — it exists so a customer can ask
"what changed?" or go back to an earlier plan, not to replay a booking.
"""
from typing import Any

_TRIP_FIELDS = ("origin", "destination", "start_date", "end_date", "duration_days", "adults", "children", "infants", "budget")


def _flight_facts(flight: dict | None) -> dict | None:
    if not flight:
        return None
    itineraries = flight.get("itineraries") or []
    segs = (itineraries[0].get("segments") if itineraries else None) or []
    first, last = (segs[0], segs[-1]) if segs else ({}, {})
    return {
        "offer_id": flight.get("offer_id"),
        "price": flight.get("price"),
        "currency": flight.get("currency"),
        "airline": first.get("carrier_name") or first.get("carrier"),
        "flight_number": f"{first.get('carrier', '')}{first.get('flight_number', '')}" or None,
        "from": first.get("from"),
        "to": last.get("to"),
        "departure": first.get("departure"),
    }


def _hotel_facts(hotel: dict | None) -> dict | None:
    if not hotel:
        return None
    return {
        "hotel_id": hotel.get("hotel_id"), "name": hotel.get("name"), "price": hotel.get("price"),
        "currency": hotel.get("currency"), "room_type": hotel.get("room_type"),
    }


def _num(value: Any) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return 0.0


def build_snapshot(values: dict) -> dict:
    """From a planner state's values."""
    trip = values.get("trip_request") or {}
    flight, hotel = _flight_facts(values.get("selected_flight")), _hotel_facts(values.get("selected_hotel"))
    total = _num((flight or {}).get("price")) + _num((hotel or {}).get("price"))
    currency = (flight or {}).get("currency") or (hotel or {}).get("currency")
    return {
        "trip": {k: trip.get(k) for k in _TRIP_FIELDS if trip.get(k) not in (None, "")},
        "flight": flight,
        "hotel": hotel,
        "total": round(total, 2) if total else None,
        "currency": currency,
    }


def same_plan(a: dict | None, b: dict | None) -> bool:
    return bool(a) and bool(b) and a == b


def _money(currency: str | None, amount: Any) -> str:
    n = _num(amount)
    text = f"{n:,.0f}" if n == int(n) else f"{n:,.2f}"
    return f"{currency or ''} {text}".strip()


def diff_snapshots(prev: dict | None, new: dict) -> tuple[str, list[str]]:
    """(one-line summary, dependency notes). The first version reads 'First
    plan'. Dependency notes flag things that may no longer line up — they
    are prompts to check, not claims that something is wrong."""
    if not prev:
        return "First plan", []
    changes: list[str] = []
    notes: list[str] = []

    pt, nt = prev.get("trip") or {}, new.get("trip") or {}
    for key, label in (("destination", "Destination"), ("origin", "From"), ("adults", "Adults"), ("children", "Children"), ("infants", "Infants")):
        if pt.get(key) != nt.get(key):
            changes.append(f"{label}: {pt.get(key) or '—'} → {nt.get(key) or '—'}")
    if (pt.get("start_date"), pt.get("end_date")) != (nt.get("start_date"), nt.get("end_date")):
        changes.append(f"Dates: {pt.get('start_date') or '—'}–{pt.get('end_date') or '—'} → {nt.get('start_date') or '—'}–{nt.get('end_date') or '—'}")
    elif pt.get("duration_days") != nt.get("duration_days"):
        changes.append(f"Length: {pt.get('duration_days') or '—'} → {nt.get('duration_days') or '—'} days")

    pf, nf = prev.get("flight"), new.get("flight")
    if (pf or {}).get("offer_id") != (nf or {}).get("offer_id"):
        if nf and pf:
            changes.append(f"Flight: {pf.get('airline') or 'previous'} → {nf.get('airline') or 'new'} ({_money(nf.get('currency'), nf.get('price'))})")
        elif nf:
            changes.append(f"Flight added: {nf.get('airline') or 'flight'} ({_money(nf.get('currency'), nf.get('price'))})")
        else:
            changes.append("Flight removed")
    ph, nh = prev.get("hotel"), new.get("hotel")
    if (ph or {}).get("hotel_id") != (nh or {}).get("hotel_id") or (ph or {}).get("name") != (nh or {}).get("name"):
        if nh and ph:
            changes.append(f"Hotel: {ph.get('name') or 'previous'} → {nh.get('name') or 'new'} ({_money(nh.get('currency'), nh.get('price'))})")
        elif nh:
            changes.append(f"Hotel added: {nh.get('name') or 'hotel'}")
        else:
            changes.append("Hotel removed")
    if prev.get("total") != new.get("total") and new.get("total"):
        changes.append(f"Total: {_money(prev.get('currency'), prev.get('total')) if prev.get('total') else '—'} → {_money(new.get('currency'), new.get('total'))}")

    dates_changed = (pt.get("start_date"), pt.get("end_date")) != (nt.get("start_date"), nt.get("end_date"))
    flight_changed = (pf or {}).get("offer_id") != (nf or {}).get("offer_id")
    hotel_changed = (ph or {}).get("hotel_id") != (nh or {}).get("hotel_id")
    if dates_changed and nh and not hotel_changed:
        notes.append("Your dates changed — check that the hotel check-in and check-out still match.")
    if dates_changed and nf and not flight_changed:
        notes.append("Your dates changed — the selected flight may no longer match; consider changing it.")
    if flight_changed and nf and nh:
        notes.append("Your flight changed — check the arrival time against your hotel check-in and any transfers.")
    if pt.get("destination") != nt.get("destination") and (nh or nf):
        notes.append("Your destination changed — flight and hotel were chosen for the old one.")

    return ("; ".join(changes) if changes else "Itinerary refreshed (no flight, hotel or date changes)"), notes
