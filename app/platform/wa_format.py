"""WhatsApp-friendly rendering of flight and hotel options.

Everything shown comes from the provider's own offer fields — a missing
field is simply left out, never guessed. Offers that come from the built-in
sample data (no live provider connected) are labelled as samples so nobody
mistakes them for real fares.
"""
import re
from datetime import datetime
from typing import Any

_BAGGAGE_WORDS = {"checked": "checked", "carry_on": "carry-on"}
_CABIN_WORDS = {
    "economy": "Economy", "premium_economy": "Premium Economy", "business": "Business", "first": "First",
}


def _parse_dt(value: Any) -> datetime | None:
    if not value or not isinstance(value, str):
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None


def fmt_time(value: Any) -> str:
    dt = _parse_dt(value)
    return dt.strftime("%H:%M") if dt else ""


def fmt_date(value: Any) -> str:
    dt = _parse_dt(value)
    return f"{dt.day} {dt.strftime('%b')}" if dt else ""


def fmt_duration(value: Any) -> str:
    """ISO 8601 ("PT7H15M") -> "7h 15m"; anything else -> ""."""
    if not value or not isinstance(value, str):
        return ""
    m = re.fullmatch(r"P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?", value)
    if not m or not any(m.groups()):
        return ""
    days, hours, minutes = (int(g) if g else 0 for g in m.groups())
    hours += days * 24
    parts = []
    if hours:
        parts.append(f"{hours}h")
    if minutes:
        parts.append(f"{minutes:02d}m" if hours else f"{minutes}m")
    return " ".join(parts)


def money(currency: Any, amount: Any) -> str:
    try:
        value = float(amount)
    except (TypeError, ValueError):
        return f"{currency or ''} {amount}".strip() if amount not in (None, "") else ""
    text = f"{value:,.0f}" if value == int(value) else f"{value:,.2f}"
    return f"{currency or ''} {text}".strip()


def stops_label(segments: list[dict]) -> str:
    n = max(len(segments) - 1, 0)
    if n == 0:
        return "Non-stop"
    via = [s.get("to") for s in segments[:-1] if s.get("to")]
    suffix = f" via {', '.join(via)}" if via else ""
    return f"{n} stop{'s' if n > 1 else ''}{suffix}"


def _carrier(seg: dict) -> str:
    name = seg.get("carrier_name") or seg.get("carrier") or ""
    number = seg.get("flight_number") or ""
    code = seg.get("carrier") or ""
    flight = f"{code}{number}" if number else ""
    if name and flight:
        return f"{name} {flight}"
    return name or flight


def is_sample(opt: dict) -> bool:
    return str(opt.get("offer_id") or opt.get("hotel_id") or "").lower().startswith("mock")


def _bags(segments: list[dict]) -> str:
    """Included baggage of the first segment, e.g. '1 checked bag'. Empty
    when the provider didn't say (never assumes 'none')."""
    if not segments:
        return ""
    items = []
    for b in segments[0].get("included_baggage") or []:
        qty = b.get("quantity")
        kind = _BAGGAGE_WORDS.get(b.get("type"), b.get("type") or "bag")
        if qty:
            items.append(f"{qty} {kind}")
    return ", ".join(items)


def flight_slice_line(itinerary: dict) -> str:
    """'DXB 09:00 -> LHR 17:15 (+1)  15 Nov' for one direction."""
    segments = itinerary.get("segments") or []
    if not segments:
        return ""
    first, last = segments[0], segments[-1]
    dep, arr = first.get("departure"), last.get("arrival")
    d1, d2 = _parse_dt(dep), _parse_dt(arr)
    plus = ""
    if d1 and d2 and d2.date() > d1.date():
        plus = f" (+{(d2.date() - d1.date()).days})"
    route = f"{first.get('from', '')} {fmt_time(dep)} → {last.get('to', '')} {fmt_time(arr)}{plus}".strip()
    date = fmt_date(dep)
    return f"{route}  {date}".rstrip()


def flight_row(opt: dict) -> tuple[str, str]:
    """(title <=24, description <=72) for a WhatsApp list row."""
    itineraries = opt.get("itineraries") or []
    first_segs = (itineraries[0].get("segments") if itineraries else None) or []
    airline = (first_segs[0].get("carrier_name") or first_segs[0].get("carrier") or "Flight") if first_segs else "Flight"
    price = money(opt.get("currency"), opt.get("price"))
    # The price is what a traveler decides on, so it is never the part
    # that gets cut when the title hits WhatsApp's 24-character limit.
    room = 24 - len(" · ") - len(price)
    title = f"{airline[:max(room, 4)].rstrip()} · {price}" if price else airline
    bits = []
    if itineraries:
        slice_line = flight_slice_line(itineraries[0])
        if slice_line:
            bits.append(slice_line.rsplit("  ", 1)[0])
        bits.append(stops_label(first_segs))
    labels = opt.get("labels") or []
    if labels:
        bits.append("/".join(labels))
    return title[:24], " · ".join(b for b in bits if b)[:72] or "Flight option"


def flight_option_block(number: int, opt: dict, *, compact: bool = False) -> str:
    itineraries = opt.get("itineraries") or []
    first_segs = (itineraries[0].get("segments") if itineraries else None) or []
    head_carrier = _carrier(first_segs[0]) if first_segs else "Flight"
    tags = f"  _{' · '.join(opt.get('labels') or [])}_" if opt.get("labels") else ""
    lines = [f"*{number}. {head_carrier or 'Flight'}*{tags}"]
    for i, itin in enumerate(itineraries[:2]):
        segs = itin.get("segments") or []
        slice_line = flight_slice_line(itin)
        if not slice_line:
            continue
        prefix = "" if len(itineraries) == 1 else ("Out: " if i == 0 else "Back: ")
        lines.append(f"{prefix}{slice_line}")
        meta = [m for m in (fmt_duration(itin.get("duration")), stops_label(segs)) if m]
        if i == 0:
            cabin = opt.get("cabin_class_marketing_name") or _CABIN_WORDS.get(opt.get("cabin_class") or "", "")
            if cabin:
                meta.append(cabin)
        if meta:
            lines.append("   " + " · ".join(meta))
        if len(segs) > 1 and not compact:
            for s in segs:
                lines.append(f"   • {_carrier(s)} {s.get('from', '')}→{s.get('to', '')} {fmt_time(s.get('departure'))}")
    bags = _bags(first_segs)
    if bags:
        lines.append(f"Bags included: {bags}")
    price = money(opt.get("currency"), opt.get("price"))
    if price:
        lines.append(f"*{price}* total for all travellers")
    notes = []
    if opt.get("refundable") is True:
        notes.append("refundable")
    elif opt.get("refundable") is False and opt.get("changeable") is not None:
        notes.append("non-refundable")
    if opt.get("changeable") is True:
        notes.append("changes allowed")
    if notes:
        lines.append("Fare: " + ", ".join(notes))
    return "\n".join(lines)


def hotel_row(opt: dict) -> tuple[str, str]:
    price = money(opt.get("currency"), opt.get("price"))
    bits = [b for b in (price, f"★{opt['rating']}" if opt.get("rating") else "", "/".join(opt.get("labels") or [])) if b]
    return str(opt.get("name") or "Hotel")[:24], " · ".join(bits)[:72] or "Hotel option"


def hotel_option_block(number: int, opt: dict) -> str:
    tags = f"  _{' · '.join(opt.get('labels') or [])}_" if opt.get("labels") else ""
    lines = [f"*{number}. {opt.get('name') or 'Hotel'}*{tags}"]
    meta = []
    if opt.get("rating"):
        meta.append(f"★ {opt['rating']}")
    if opt.get("review_score"):
        count = f" ({opt['review_count']} reviews)" if opt.get("review_count") else ""
        meta.append(f"Guest score {opt['review_score']}{count}")
    if opt.get("room_type"):
        meta.append(str(opt["room_type"]).title())
    if meta:
        lines.append(" · ".join(meta))
    if opt.get("address"):
        lines.append(str(opt["address"]))
    amenities = [a for a in (opt.get("amenities") or []) if isinstance(a, str)][:4]
    if amenities:
        lines.append(", ".join(amenities))
    price = money(opt.get("currency"), opt.get("price"))
    if price:
        lines.append(f"*{price}* for the stay")
    return "\n".join(lines)


def options_message(payload: dict) -> str:
    """The detail text sent just before a flight/hotel pick list."""
    kind = payload.get("type")
    options = payload.get("options") or []
    if not options:
        return ""
    if kind == "flight_selection":
        head = "✈️ *Flight options*"
        blocks = [flight_option_block(i, o) for i, o in enumerate(options, start=1)]
    else:
        head = "🏨 *Hotel options*"
        blocks = [hotel_option_block(i, o) for i, o in enumerate(options, start=1)]
    sample = "\n\n_These are sample options for now — live prices appear once the live provider is connected._" if any(is_sample(o) for o in options) else ""
    return f"{head}\n\n" + "\n\n".join(blocks) + sample + "\n\nTap the button below to choose, or skip this step."


LIST_BODY_LIMIT = 1024  # WhatsApp's cap on an interactive list's body text


def selection_body(payload: dict, question: str) -> str | None:
    """Everything a customer needs to choose — the options' details AND the
    question — as the body of the one interactive list message, so there is no
    separate wall of text followed by a disconnected "which one?" prompt.
    None when it doesn't fit WhatsApp's limit (the caller then sends the full
    detail message first, as before)."""
    kind = payload.get("type")
    options = payload.get("options") or []
    if not options:
        return None
    if kind == "flight_selection":
        head = "✈️ *Flight options*"
        blocks = [flight_option_block(i, o, compact=True) for i, o in enumerate(options, start=1)]
    else:
        head = "🏨 *Hotel options*"
        blocks = [hotel_option_block(i, o) for i, o in enumerate(options, start=1)]
    sample = "_Sample options — live prices appear once the live provider is connected._\n\n" if any(is_sample(o) for o in options) else ""
    body = f"{head}\n\n" + "\n\n".join(blocks) + f"\n\n{sample}{question}"
    return body if len(body) <= LIST_BODY_LIMIT else None
