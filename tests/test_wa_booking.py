"""WhatsApp passenger-detail collection: questions, validation, ordering,
summary and sealing. Pure logic, no network."""
import pytest

from app.config import settings
from app.platform import wa_booking as wb

QUOTE = {"provider_base": 400.0, "customer_facing": 420.0, "currency": "USD"}


def draft(n=1, passport=False, email="ann@example.com"):
    return wb.new_draft(offer_id="off_1", passenger_ids=[f"pas_{i}" for i in range(n)], need_passport=passport, quote=QUOTE,
                        email=email, phone="+971501234567", currency="USD", destination="London")


def answer_all(d, answers):
    for value in answers:
        ok, err = wb.validate_answer(d["field"], value)
        assert err is None, (d["field"], value, err)
        d = wb.record_answer(d, ok)
    return d


@pytest.mark.parametrize("raw,iso", [
    ("28/03/1990", "1990-03-28"), ("28-03-1990", "1990-03-28"), ("1990-03-28", "1990-03-28"),
    ("28.03.1990", "1990-03-28"), ("28 Mar 1990", "1990-03-28"), ("28 March 1990", "1990-03-28"),
])
def test_dates_in_common_formats_are_understood(raw, iso):
    assert wb.parse_date(raw) == iso


def test_unreadable_dates_are_rejected_with_help():
    assert wb.parse_date("last tuesday") is None
    value, err = wb.validate_answer("born_on", "last tuesday")
    assert value is None and "DD/MM/YYYY" in err


@pytest.mark.parametrize("field,raw,expected", [
    ("title", "Mr", "mr"), ("title", "dr.", "dr"), ("gender", "F", "f"), ("gender", "male", "m"),
    ("given_name", "Ann-Marie", "Ann-Marie"), ("family_name", "O'Neil", "O'Neil"),
    ("born_on", "02/01/1990", "1990-01-02"), ("passport_number", " ab 123 ", None),
    ("passport_country", "ae", "AE"), ("email", "Ann@Example.COM", "ann@example.com"),
])
def test_valid_answers_are_normalised(field, raw, expected):
    value, err = wb.validate_answer(field, raw)
    if expected is None:
        assert err is not None        # a passport number with spaces inside is not accepted
    else:
        assert err is None and value == expected


@pytest.mark.parametrize("field,raw", [
    ("title", "Lord"), ("gender", "x"), ("given_name", "<script>"), ("given_name", "R2D2"),
    ("born_on", "01/01/2999"), ("born_on", "31/02/1990"), ("passport_expiry", "01/01/2001"),
    ("passport_country", "UAE"), ("passport_number", "a;drop"), ("email", "not-an-email"), ("given_name", "   "),
])
def test_bad_answers_are_rejected_with_a_message(field, raw):
    value, err = wb.validate_answer(field, raw)
    assert value is None and err


def test_one_passenger_without_passport_asks_five_questions_in_order():
    d = draft()
    asked = []
    while d["field"]:
        asked.append(d["field"])
        d = wb.record_answer(d, {"title": "mr", "gender": "m", "given_name": "Ann", "family_name": "Lee", "born_on": "1990-01-02"}[d["field"]])
    assert asked == ["title", "gender", "given_name", "family_name", "born_on"]


def test_passport_questions_only_when_the_airline_requires_them():
    assert wb.fields_for(False) == wb.BASE_FIELDS
    assert wb.fields_for(True)[-3:] == ["passport_number", "passport_expiry", "passport_country"]


def test_email_is_asked_first_only_when_unknown():
    assert draft(email=None)["field"] == "email"
    assert draft(email="a@b.co")["field"] == "title"
    d = wb.record_answer(draft(email=None), "ann@example.com")
    assert d["email"] == "ann@example.com" and d["field"] == "title"


def test_two_passengers_are_collected_one_after_the_other():
    d = draft(2, passport=True)
    d = answer_all(d, ["Mr", "M", "Ann", "Lee", "02/01/1990", "AB12345", "01/01/2034", "AE",
                       "Ms", "F", "Bo", "Lee", "03/02/2015", "CD67890", "01/01/2033", "AE"])
    assert d["field"] is None
    assert [p["given_name"] for p in d["passengers"]] == ["Ann", "Bo"]
    people = wb.build_passengers(d)
    assert people[0]["passport_number"] == "AB12345" and people[1]["born_on"] == "2015-02-03"
    assert people[0]["email"] == "ann@example.com" and people[0]["phone_number"] == "+971501234567"


def test_prompts_name_the_passenger_when_there_are_several():
    d = draft(2)
    assert "Passenger 1 of 2" in wb.current_prompt(d)
    d = answer_all(d, ["Mr", "M", "Ann", "Lee", "02/01/1990"])
    assert "Passenger 2 of 2" in wb.current_prompt(d)
    assert "Passenger" not in wb.current_prompt(draft(1))


def test_summary_masks_the_passport_and_states_the_total():
    d = answer_all(draft(1, passport=True), ["Mr", "M", "Ann", "Lee", "02/01/1990", "AB12345", "01/01/2034", "AE"])
    text = wb.summary_text(d)
    assert "Ann Lee" in text and "02 Jan 1990" in text and "USD 420.00" in text
    assert "AB12345" not in text and text.count("•") >= 3 and "345" in text
    assert "hotel separately" in text


def test_cancel_confirm_and_edit_phrases():
    assert all(wb.CANCEL_RE.match(t) for t in ["cancel", "Stop", "never mind", "start over!"])
    assert all(wb.CONFIRM_RE.match(t) for t in ["yes", "Y", "confirm", "looks good", "go ahead"])
    assert all(wb.EDIT_RE.match(t) for t in ["edit", "no", "wrong details", "change"])
    assert not wb.CANCEL_RE.match("cancel my gym membership")


def test_draft_is_encrypted_at_rest(monkeypatch):
    from cryptography.fernet import Fernet

    monkeypatch.setattr(settings, "whatsapp_token_encryption_key", Fernet.generate_key().decode())
    d = answer_all(draft(1, passport=True), ["Mr", "M", "Ann", "Lee", "02/01/1990", "AB12345", "01/01/2034", "AE"])
    sealed = wb.seal(d)
    assert sealed.startswith("enc:") and "\"AB12345\"" not in sealed and "\"Ann\"" not in sealed  # base64 can contain "Ann" by chance; a quote never appears in it
    assert wb.unseal(sealed) == d


def test_unseal_handles_missing_and_corrupt_values(monkeypatch):
    monkeypatch.setattr(settings, "whatsapp_token_encryption_key", "")
    assert wb.unseal(None) is None
    assert wb.unseal("plain:{not json") is None
    assert wb.unseal(wb.seal({"a": 1})) == {"a": 1}


# --- payment link choice ---------------------------------------------------------------------

def test_payment_link_prefers_a_reachable_hosted_link_then_our_pay_page(monkeypatch):
    from app.platform.routers import whatsapp as wa

    monkeypatch.setattr(settings, "public_web_base_url", "https://app.example.com")
    assert wa._payment_link("https://checkout.paddle.com/x?_ptxn=t1", "t1", "pk_abc") == "https://checkout.paddle.com/x?_ptxn=t1"
    # Paddle's default link can point at localhost in development: never send that
    assert wa._payment_link("https://localhost:3000?_ptxn=t1", "t1", "pk_abc") == "https://app.example.com/pay?txn=t1&agency=pk_abc"
    assert wa._payment_link(None, "t1", "pk_abc") == "https://app.example.com/pay?txn=t1&agency=pk_abc"


def test_payment_link_is_none_when_nothing_is_reachable(monkeypatch):
    from app.platform.routers import whatsapp as wa

    monkeypatch.setattr(settings, "public_web_base_url", "")
    monkeypatch.setattr(settings, "frontend_base_url", "http://localhost:3000")
    assert wa._payment_link("https://localhost:3000?_ptxn=t1", "t1", "pk_abc") is None
    assert wa._payment_link(None, "t1", "pk_abc") is None
