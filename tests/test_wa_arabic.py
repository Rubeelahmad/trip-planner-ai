"""Arabic WhatsApp: detection, translation coverage, WhatsApp length limits,
dynamic values left intact, and the send wrappers."""
import re

import pytest

from app.platform import intent_router as ir
from app.platform import wa_booking, wa_format, wa_text
from app.platform.routers import whatsapp as wa

AR_LETTERS = re.compile(r"[؀-ۿ]")


@pytest.fixture(autouse=True)
def _reset_lang():
    wa_text.set_lang("en")
    yield
    wa_text.set_lang("en")


# --- detection --------------------------------------------------------------------------

@pytest.mark.parametrize("text,current,expected", [
    ("مرحبا", "en", "ar"), ("أريد رحلة إلى دبي", "en", "ar"), ("hello", "en", "en"),
    ("ok", "ar", "ar"), ("AE", "ar", "ar"), ("Ann Lee", "ar", "ar"),                      # short Latin replies keep Arabic
    ("I would like to plan a trip to Rome next month please", "ar", "en"),               # a real English sentence switches back
    ("", "ar", "ar"), ("12345", "ar", "ar"),
])
def test_language_detection(text, current, expected):
    assert wa_text.detect(text, current) == expected


# --- coverage and limits -------------------------------------------------------------------

def _all_menus():
    return {"menu": wa._MENU_ROWS, "styles": wa._STYLE_ROWS, "review": wa._ITINERARY_REVIEW_ROWS}


@pytest.mark.parametrize("name", ["menu", "styles", "review"])
def test_every_menu_row_has_arabic_and_fits_whatsapp(name):
    rows = _all_menus()[name]
    for _rid, title, desc in rows:
        assert wa_text.localize(title, "ar") != title, f"no Arabic for title {title!r}"
        assert wa_text.localize(desc, "ar") != desc, f"no Arabic for description {desc!r}"
    for _id, title, desc in wa_text.localize_rows(rows, "ar"):
        assert AR_LETTERS.search(title) and len(title) <= 24
        assert AR_LETTERS.search(desc) and len(desc) <= 72


def test_buttons_and_prompts_are_translated_within_limits():
    labels = [*wa._BOOKING_OFFER_BUTTONS, ("a", "Confirm & pay"), ("b", "Edit details"), ("c", "Cancel"), ("d", "Yes, that trip"), ("e", "Choose another")]
    for _id, label in labels:
        out = wa_text.localize_buttons([(_id, label)], "ar")[0][1]
        assert AR_LETTERS.search(out) and len(out) <= 20
    for const in (wa._MENU_GREETING, wa._MENU_BUTTON_LABEL, wa._STYLE_PROMPT, wa._STYLE_BUTTON_LABEL, wa._ITINERARY_REVIEW_PROMPT,
                  wa._BOOKING_OFFER_PROMPT, wa._ABANDONMENT_NUDGE_TEXT):
        assert wa_text.localize(const, "ar") != const, f"missing Arabic for {const[:50]!r}"
    assert len(wa_text.localize(wa._MENU_BUTTON_LABEL, "ar")) <= 20


def test_english_is_never_touched():
    assert wa_text.localize("Plan a new trip") == "Plan a new trip"
    assert wa_text.localize_rows(wa._MENU_ROWS, "en") == wa._MENU_ROWS


def test_unknown_text_falls_back_to_english_not_a_blank():
    assert wa_text.localize("Some brand new sentence nobody translated", "ar") == "Some brand new sentence nobody translated"


# --- dynamic values stay intact -------------------------------------------------------------

def test_references_prices_and_names_are_preserved_in_templates():
    out = wa_text.localize("Found it — TRP-7K42M: London · 11-01 to 11-05 · in progress.", "ar")
    assert "TRP-7K42M" in out and "London" in out and "11-01" in out and "قيد التنفيذ" in out and "Found it" not in out
    out = wa_text.localize("Here's your total for Paris: *USD 946.58*", "ar")
    assert "Paris" in out and "USD 946.58" in out and "Here's" not in out
    out = wa_text.localize("Payment received — your flight is booked! ✅ Booking reference: IDLL5W", "ar")
    assert "IDLL5W" in out and "Payment received" not in out
    out = wa_text.localize(
        "The airline's fare has changed from USD 800.00 to USD 870.00. Reply *book* to continue at the new price, "
        "or *agent* to talk it over with a travel agent.", "ar")
    assert "USD 800.00" in out and "USD 870.00" in out


def test_style_and_traveller_fragments_inside_templates_are_translated():
    out = wa_text.localize(
        "Lovely — a honeymoon trip! ✨ Tell me where you'd like to go, roughly when, and how many of you are travelling. "
        "Not sure yet? Reply *surprise me* and I'll suggest a plan.", "ar")
    assert "شهر العسل" in out and "honeymoon" not in out
    tail = ("exactly as they appear on the passport. Your details are encrypted and used only for this booking. "
            "Type *cancel* at any time to stop.")
    one = wa_text.localize(f"Let's book your flight! ✈️ I need details for the traveller, {tail}", "ar")
    many = wa_text.localize(f"Let's book your flight! ✈️ I need details for all 3 travellers, {tail}", "ar")
    assert "المسافر" in one and "(3)" in many and "travellers" not in many


def test_flight_blocks_have_no_english_labels_left():
    flight = {"option_id": "0", "price": "412.50", "currency": "USD", "labels": ["Cheapest"], "cabin_class_marketing_name": "Economy",
              "refundable": False, "changeable": True, "itineraries": [{"duration": "PT8H15M", "segments": [
                  {"from": "DXB", "to": "LHR", "departure": "2026-11-15T22:30:00", "arrival": "2026-11-16T03:45:00", "carrier": "EK",
                   "carrier_name": "Emirates", "flight_number": "3", "included_baggage": [{"type": "checked", "quantity": 1}]}]}]}
    text = wa_text.localize(wa_format.options_message({"type": "flight_selection", "options": [flight]}), "ar")
    for english in ("Non-stop", "Bags included", "total for all travellers", "Flight options", "Cheapest", "Economy", "non-refundable"):
        assert english not in text, english
    assert "EK3" in text and "DXB" in text and "USD 412.50" in text and "8h 15m" in text   # data untouched
    assert "2 توقف" in wa_text.localize("Alpha · 2 stops via IST, DOH", "ar")


# --- passenger questions --------------------------------------------------------------------

def _draft():
    return wa_booking.new_draft(offer_id="o", passenger_ids=["p1", "p2"], need_passport=True, quote={"customer_facing": 420.0},
                                email="a@b.co", phone="+971500000000", currency="USD", destination="London")


def test_passenger_prompts_and_summary_in_arabic():
    d = _draft()
    for field in [*wa_booking.fields_for(True), "email"]:
        d["field"] = field
        assert AR_LETTERS.search(wa_booking.current_prompt(d, "ar")), field
    d["field"] = "title"
    assert "المسافر 1 من 2" in wa_booking.current_prompt(d, "ar")
    d["passengers"] = [{"title": "mr", "gender": "m", "given_name": "Ann", "family_name": "Lee", "born_on": "1990-01-02",
                        "passport_number": "AB12345", "passport_expiry": "2034-01-01", "passport_country": "AE"}] * 2
    s = wa_booking.summary_text(d, "ar")
    assert "Ann Lee" in s and "02/01/1990" in s and "USD 420.00" in s and "AB12345" not in s and AR_LETTERS.search(s)


def test_arabic_answers_to_confirm_cancel_and_edit_are_understood():
    assert wa_booking.CONFIRM_RE.match("نعم") and wa_booking.CONFIRM_RE.match("تأكيد")
    assert wa_booking.CANCEL_RE.match("إلغاء") and wa_booking.CANCEL_RE.match("توقف")
    assert wa_booking.EDIT_RE.match("تعديل") and wa_booking.EDIT_RE.match("لا")


def test_passport_names_must_use_latin_letters():
    value, err = wa_booking.validate_answer("given_name", "أحمد")
    assert value is None and "English letters" in err
    assert wa_booking.validate_answer("given_name", "Ahmed")[0] == "Ahmed"
    assert wa_booking.validate_answer("family_name", "O'Neil-Smith")[0] == "O'Neil-Smith"


# --- the send wrappers ------------------------------------------------------------------------

async def test_wrappers_localise_everything_that_leaves(monkeypatch):
    seen = {}

    async def raw_text(**kw): seen["text"] = kw
    async def raw_list(**kw): seen["list"] = kw
    async def raw_buttons(**kw): seen["buttons"] = kw

    monkeypatch.setattr(wa, "_raw_send_text_message", raw_text)
    monkeypatch.setattr(wa, "_raw_send_list_menu", raw_list)
    monkeypatch.setattr(wa, "_raw_send_button_menu", raw_buttons)
    wa_text.set_lang("ar")
    await wa.send_text_message(phone_number_id="1", access_token="t", to="9", text="Shall I take payment with these details?")
    await wa.send_list_menu(phone_number_id="1", access_token="t", to="9", body_text=wa._MENU_GREETING, button_label="See options", rows=wa._MENU_ROWS)
    await wa.send_button_menu(phone_number_id="1", access_token="t", to="9", body_text="Ready to lock this in?", buttons=wa._BOOKING_OFFER_BUTTONS)
    assert AR_LETTERS.search(seen["text"]["text"])
    assert AR_LETTERS.search(seen["list"]["body_text"]) and len(seen["list"]["button_label"]) <= 20
    assert all(len(t) <= 24 and AR_LETTERS.search(t) for _i, t, _d in seen["list"]["rows"])
    assert all(len(label) <= 20 and AR_LETTERS.search(label) for _i, label in seen["buttons"]["buttons"])
    wa_text.set_lang("en")
    await wa.send_text_message(phone_number_id="1", access_token="t", to="9", text="Shall I take payment with these details?")
    assert seen["text"]["text"] == "Shall I take payment with these details?"


def test_arabic_keywords_reach_the_intent_router():
    assert ir.classify_rules("أريد التحدث مع موظف").intent == ir.Intent.HUMAN_HANDOFF
    assert ir.classify_rules("رحلاتي").intent == ir.Intent.MY_TRIPS
    assert ir.classify_rules("أريد إلغاء الحجز واسترداد المبلغ").intent == ir.Intent.CANCEL_OR_REFUND
    assert ir.classify_rules("احجزها").intent == ir.Intent.BOOK_TRIP


def test_names_of_hotels_and_airlines_are_never_translated():
    block = "\n".join([
        "*2. London Luxury Suites*  _Top rated_",
        "★ 4.8 · Guest score 9.4 (2108 reviews) · Suite",
        "*1. First Choice Hotel*",
        "★ 3 · Guest score 7.0 (10 reviews) · Standard",
    ])
    out = wa_text.localize(block, "ar")
    assert "London Luxury Suites" in out and "First Choice Hotel" in out       # names untouched
    assert "· جناح" in out and "الأعلى تقييماً" in out and "تقييم النزلاء" in out  # labels translated
    cabin = wa_text.localize("   7h 54m · Non-stop · Economy", "ar")
    assert "اقتصادية" in cabin and "Economy" not in cabin
    assert "2 توقف عبر IST" in wa_text.localize("Alpha · 2 stops via IST", "ar")


def test_validation_messages_have_arabic():
    for message in ("Gender must be M or F.", "Choose a valid title.", "Enter a valid date of birth.", "Passport must not be expired.",
                    "Please type the name with English letters, exactly as it is spelled on the passport.",
                    "That doesn't look right — could you check it and send it again?"):
        assert AR_LETTERS.search(wa_text.localize(message, "ar")), message
    assert wa_booking.validate_answer("gender", "أحمد")[1] == "Gender must be M or F."
    assert "should" not in (wa_booking.validate_answer("title", "x" * 50)[1] or "")
