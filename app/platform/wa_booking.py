"""Collecting passenger details over WhatsApp so a flight can be booked
end to end.

Everything here is pure (no database, no network) so it can be tested
exhaustively: the questions, per-answer validation, the order fields are
asked in, the confirmation summary, and sealing the draft at rest.

Validation reuses the web checkout's own rules (FlightPassengerInfo), so a
passenger accepted here is exactly one the booking API would accept: names
are letters only, the date of birth is a real past date, the passport is
not expired, and so on. Passport questions are asked only when the live
offer says the airline needs them.
"""
import json
import re
from datetime import datetime
from typing import Any

from pydantic import ValidationError

from app.config import settings
from app.platform import crypto
from app.platform.schemas import FlightPassengerInfo

BASE_FIELDS = ["title", "gender", "given_name", "family_name", "born_on"]
PASSPORT_FIELDS = ["passport_number", "passport_expiry", "passport_country"]
CANCEL_RE = re.compile(r"^\s*(cancel|stop|quit|exit|never ?mind|start over|إلغاء|الغاء|توقف|لا أريد)\s*[.!؟]?\s*$", re.I)
CONFIRM_RE = re.compile(r"^\s*(yes|y|confirm|confirmed|correct|ok(?:ay)?|looks good|pay|go ahead|نعم|أكد|اكد|تأكيد|موافق|صحيح|ادفع)\s*[.!؟]?\s*$", re.I)
EDIT_RE = re.compile(r"^\s*(edit|change|no|wrong|incorrect|redo|تعديل|عدّل|عدل|لا|خطأ)(?:\b|$)", re.I)

_DATE_FORMATS = ("%d/%m/%Y", "%d-%m-%Y", "%d.%m.%Y", "%Y-%m-%d", "%d %b %Y", "%d %B %Y", "%d %b, %Y", "%d %B, %Y")
_SAMPLE = {
    "title": "mr", "gender": "m", "given_name": "Test", "family_name": "Name", "born_on": "1990-01-01",
    "email": "test@example.com", "phone_number": "+971500000000",
    "passport_number": "AB12345", "passport_expiry": "2034-01-01", "passport_country": "AE",
}

_PROMPTS = {
    "title": "What is {who}'s title? Reply *Mr*, *Ms*, *Mrs*, *Miss* or *Dr*.",
    "gender": "Gender as shown on the passport? Reply *M* or *F*.",
    "given_name": "First (given) name, exactly as on the passport:",
    "family_name": "Last (family) name, exactly as on the passport:",
    "born_on": "Date of birth? Send it as DD/MM/YYYY, for example 28/03/1990.",
    "passport_number": "Passport number:",
    "passport_expiry": "Passport expiry date (DD/MM/YYYY):",
    "passport_country": "Passport issuing country — the 2-letter code, for example AE, PK, GB, IN:",
    "email": "What email should the airline send the ticket to?",
}


def parse_date(raw: str) -> str | None:
    """Any common day-first format -> ISO (YYYY-MM-DD); None if it isn't a date."""
    text = " ".join((raw or "").strip().split())
    for fmt in _DATE_FORMATS:
        try:
            return datetime.strptime(text, fmt).date().isoformat()
        except ValueError:
            continue
    return None


_GENERIC_BAD_ANSWER = "That doesn't look right — could you check it and send it again?"


def _friendly(msg: str) -> str:
    msg = re.sub(r"^Value error,\s*", "", msg)
    # Pydantic's own length/type messages are meaningless to a customer.
    return _GENERIC_BAD_ANSWER if re.match(r"^(String|Input|Value|Field) should|^Field required", msg) else msg


def validate_answer(field: str, raw: str) -> tuple[str | None, str | None]:
    """(normalised value, error message). Exactly one is None."""
    value = (raw or "").strip()
    if not value:
        return None, "I didn't catch that — could you send it again?"
    if field in ("given_name", "family_name") and not re.fullmatch(r"[A-Za-z][A-Za-z '\u2019.\-]*", value):
        return None, "Please type the name with English letters, exactly as it is spelled on the passport."
    if field in ("born_on", "passport_expiry"):
        iso = parse_date(value)
        if iso is None:
            return None, "That doesn't look like a date. Please use DD/MM/YYYY, for example 28/03/1990."
        value = iso
    elif field == "passport_country":
        value = value.upper()
        if not re.fullmatch(r"[A-Z]{2}", value):
            return None, "Please send the 2-letter country code, for example AE, PK or GB."
    elif field == "gender":
        value = {"male": "m", "female": "f"}.get(value.lower(), value)
        if value.lower() not in ("m", "f"):
            return None, "Gender must be M or F."
    elif field == "email":
        value = value.lower()
    probe = dict(_SAMPLE)
    if field == "email":
        probe["email"] = value
    else:
        probe[field] = value
    try:
        model = FlightPassengerInfo(**probe)
    except ValidationError as exc:
        for err in exc.errors():
            if err["loc"] and err["loc"][0] == ("email" if field == "email" else field):
                return None, _friendly(err["msg"])
        return None, "That doesn't look right — could you check it and send it again?"
    out = getattr(model, field)
    return str(out), None


def fields_for(need_passport: bool) -> list[str]:
    return BASE_FIELDS + (PASSPORT_FIELDS if need_passport else [])


def new_draft(*, offer_id: str, passenger_ids: list[str], need_passport: bool, quote: dict, email: str | None,
              phone: str, currency: str, destination: str) -> dict:
    return {
        "offer_id": offer_id, "passenger_ids": passenger_ids, "need_passport": need_passport, "quote": quote,
        "email": email, "phone": phone, "currency": currency, "destination": destination,
        "passengers": [{} for _ in passenger_ids], "idx": 0,
        "field": "email" if not email else BASE_FIELDS[0],
    }


_PROMPTS_AR = {
    "title": "ما لقب {who}؟ أرسل *Mr* أو *Ms* أو *Mrs* أو *Miss* أو *Dr*.",
    "gender": "الجنس كما في جواز السفر؟ أرسل *M* للذكر أو *F* للأنثى.",
    "given_name": "الاسم الأول كما هو مكتوب في جواز السفر (بالأحرف اللاتينية):",
    "family_name": "اسم العائلة كما هو مكتوب في جواز السفر (بالأحرف اللاتينية):",
    "born_on": "تاريخ الميلاد؟ أرسله بصيغة يوم/شهر/سنة، مثل 28/03/1990.",
    "passport_number": "رقم جواز السفر:",
    "passport_expiry": "تاريخ انتهاء الجواز (يوم/شهر/سنة):",
    "passport_country": "بلد إصدار الجواز — الرمز المكوّن من حرفين، مثل AE أو PK أو GB أو IN:",
    "email": "ما البريد الإلكتروني الذي ستُرسل إليه شركة الطيران التذكرة؟",
}


def _lang(lang: str | None) -> str:
    from app.platform import wa_text

    return lang or wa_text.get_lang()


def current_prompt(draft: dict, lang: str | None = None) -> str:
    ar = _lang(lang) == "ar"
    field, idx, total = draft["field"], draft["idx"], len(draft["passengers"])
    if ar:
        who = "المسافر" if total == 1 else f"المسافر رقم {idx + 1}"
        text = _PROMPTS_AR[field].format(who=who)
        if field != "email" and total > 1 and field == BASE_FIELDS[0]:
            return f"*المسافر {idx + 1} من {total}*\n{text}"
        return text
    who = "this passenger" if total == 1 else f"passenger {idx + 1}"
    text = _PROMPTS[field].format(who=who)
    if field not in ("email",) and total > 1 and field == BASE_FIELDS[0]:
        return f"*Passenger {idx + 1} of {total}*\n{text}"
    return text


def record_answer(draft: dict, value: str) -> dict:
    """Stores a validated answer and moves to the next question. Returns the
    updated draft; `draft['field']` becomes None once everything is collected."""
    field = draft["field"]
    if field == "email":
        draft["email"] = value
        draft["field"] = BASE_FIELDS[0]
        return draft
    draft["passengers"][draft["idx"]][field] = value
    order = fields_for(draft["need_passport"])
    pos = order.index(field)
    if pos + 1 < len(order):
        draft["field"] = order[pos + 1]
    elif draft["idx"] + 1 < len(draft["passengers"]):
        draft["idx"] += 1
        draft["field"] = BASE_FIELDS[0]
    else:
        draft["field"] = None
    return draft


def build_passengers(draft: dict) -> list[dict]:
    """The final, fully validated passenger records for the booking row."""
    out = []
    for p in draft["passengers"]:
        model = FlightPassengerInfo(
            **{**p, "email": draft["email"], "phone_number": draft["phone"]}
        )
        out.append(model.model_dump())
    return out


def _mask(value: str | None) -> str:
    return "•" * max(len(value) - 3, 0) + value[-3:] if value else ""


def summary_text(draft: dict, lang: str | None = None) -> str:
    if _lang(lang) == "ar":
        return _summary_ar(draft)
    quote, cur = draft["quote"], draft["currency"]
    lines = ["Please check the passenger details — the airline needs them exactly right:\n"]
    for i, p in enumerate(draft["passengers"], start=1):
        dob = datetime.strptime(p["born_on"], "%Y-%m-%d").strftime("%d %b %Y")
        line = f"*{i}. {p['title'].title()} {p['given_name']} {p['family_name']}* — born {dob}"
        if p.get("passport_number"):
            line += f", passport {_mask(p['passport_number'])}"
        lines.append(line)
    lines.append(f"\nTicket email: {draft['email']}")
    lines.append(f"Total to pay: *{cur} {quote['customer_facing']:,.2f}* (flight, including the agency's service fee)")
    lines.append("\nThis is for the flight only — your travel agent will confirm and quote the hotel separately.")
    return "\n".join(lines)


def _summary_ar(draft: dict) -> str:
    quote, cur = draft["quote"], draft["currency"]
    lines = ["يرجى مراجعة بيانات المسافرين — تحتاجها شركة الطيران بدقة تامة:\n"]
    for i, p in enumerate(draft["passengers"], start=1):
        dob = datetime.strptime(p["born_on"], "%Y-%m-%d").strftime("%d/%m/%Y")
        line = f"*{i}. {p['title'].title()} {p['given_name']} {p['family_name']}* — تاريخ الميلاد {dob}"
        if p.get("passport_number"):
            line += f"، جواز السفر {_mask(p['passport_number'])}"
        lines.append(line)
    lines.append(f"\nبريد التذكرة: {draft['email']}")
    lines.append(f"المبلغ المطلوب: *{cur} {quote['customer_facing']:,.2f}* (الرحلة شاملة رسوم خدمة الوكالة)")
    lines.append("\nهذا للرحلة الجوية فقط — سيؤكد موظف السفر سعر الفندق ويرسله لك بشكل منفصل.")
    return "\n".join(lines)


# --- sealing the draft at rest ---------------------------------------------------------

def seal(draft: dict) -> str:
    """Encrypts the draft (it holds identity details). Without an encryption
    key — local development only; production refuses to start without one —
    it is stored as plain JSON."""
    raw = json.dumps(draft, separators=(",", ":"))
    if settings.whatsapp_token_encryption_key:
        return "enc:" + crypto.encrypt_secret(raw)
    return "plain:" + raw


def unseal(token: str | None) -> dict | None:
    if not token:
        return None
    kind, _, body = token.partition(":")
    try:
        return json.loads(crypto.decrypt_secret(body)) if kind == "enc" else json.loads(body)
    except (ValueError, TypeError):
        return None
