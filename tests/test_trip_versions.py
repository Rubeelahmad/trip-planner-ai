"""Trip version snapshots and change summaries (pure functions)."""
from app.platform import trip_versions as tv

FLIGHT_A = {"offer_id": "off_a", "price": "400.00", "currency": "USD", "itineraries": [{"segments": [
    {"from": "DXB", "to": "LHR", "departure": "2026-11-01T08:00:00", "carrier": "EK", "carrier_name": "Emirates", "flight_number": "3"}]}]}
FLIGHT_B = {**FLIGHT_A, "offer_id": "off_b", "price": "350.00", "itineraries": [{"segments": [
    {"from": "DXB", "to": "LHR", "departure": "2026-11-01T22:00:00", "carrier": "BA", "carrier_name": "British Airways", "flight_number": "108"}]}]}
HOTEL_A = {"hotel_id": "h1", "name": "Budget Inn", "price": "79.00", "currency": "USD", "room_type": "STANDARD"}
HOTEL_B = {"hotel_id": "h2", "name": "Grand Plaza", "price": "185.00", "currency": "USD", "room_type": "DELUXE"}


def state(flight=FLIGHT_A, hotel=HOTEL_A, **trip):
    base = {"origin": "Dubai", "destination": "London", "start_date": "2026-11-01", "end_date": "2026-11-05", "adults": 2}
    base.update(trip)
    return {"trip_request": base, "selected_flight": flight, "selected_hotel": hotel}


def test_snapshot_holds_display_facts_and_total():
    snap = tv.build_snapshot(state())
    assert snap["trip"]["destination"] == "London" and snap["trip"]["adults"] == 2
    assert snap["flight"]["airline"] == "Emirates" and snap["flight"]["flight_number"] == "EK3"
    assert snap["hotel"]["name"] == "Budget Inn" and snap["total"] == 479.0 and snap["currency"] == "USD"


def test_snapshot_never_contains_provider_payloads_or_passport_data():
    flight = {**FLIGHT_A, "passengers": [{"passport_number": "X123"}], "raw": {"secret": 1}}
    text = str(tv.build_snapshot(state(flight=flight)))
    assert "passport" not in text and "secret" not in text


def test_first_plan_and_identical_plan():
    snap = tv.build_snapshot(state())
    assert tv.diff_snapshots(None, snap) == ("First plan", [])
    assert tv.same_plan(snap, tv.build_snapshot(state()))


def test_changing_the_hotel_is_summarised():
    old, new = tv.build_snapshot(state()), tv.build_snapshot(state(hotel=HOTEL_B))
    summary, notes = tv.diff_snapshots(old, new)
    assert "Hotel: Budget Inn → Grand Plaza" in summary and "Total: USD 479 → USD 585" in summary
    assert notes == []


def test_changing_the_flight_flags_the_hotel_check_in():
    old, new = tv.build_snapshot(state()), tv.build_snapshot(state(flight=FLIGHT_B))
    summary, notes = tv.diff_snapshots(old, new)
    assert "Flight: Emirates → British Airways" in summary
    assert any("arrival time" in n for n in notes)           # a hotel is booked around the old arrival
    no_hotel = tv.diff_snapshots(tv.build_snapshot(state(hotel=None)), tv.build_snapshot(state(flight=FLIGHT_B, hotel=None)))[1]
    assert not any("arrival time" in n for n in no_hotel)    # nothing to cross-check without a hotel


def test_changing_dates_flags_flight_and_hotel_that_were_kept():
    old, new = tv.build_snapshot(state()), tv.build_snapshot(state(start_date="2026-11-10", end_date="2026-11-14"))
    summary, notes = tv.diff_snapshots(old, new)
    assert "Dates: 2026-11-01–2026-11-05 → 2026-11-10–2026-11-14" in summary
    assert any("hotel check-in" in n for n in notes) and any("flight may no longer match" in n for n in notes)


def test_changing_destination_warns_that_choices_were_for_the_old_one():
    _s, notes = tv.diff_snapshots(tv.build_snapshot(state()), tv.build_snapshot(state(destination="Paris")))
    assert any("old one" in n for n in notes)


def test_refresh_with_no_real_change_is_described_honestly():
    old = tv.build_snapshot(state())
    new = {**old, "total": old["total"], "hotel": {**old["hotel"], "price": "79.00"}}
    assert tv.same_plan(old, new)
