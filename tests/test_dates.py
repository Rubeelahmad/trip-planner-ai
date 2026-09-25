from datetime import datetime

from app.agents.dates import resolve_dates
from app.agents.state import TripDetails


def test_fills_missing_dates_from_duration():
    resolved = resolve_dates(TripDetails(destination="Japan", duration_days=7))

    assert resolved.start_date is not None
    assert resolved.end_date is not None
    assert resolved.dates_assumed is True

    start = datetime.fromisoformat(resolved.start_date).date()
    end = datetime.fromisoformat(resolved.end_date).date()
    assert (end - start).days == 7


def test_keeps_explicit_dates_untouched():
    resolved = resolve_dates(
        TripDetails(destination="Japan", start_date="2027-01-01", end_date="2027-01-10")
    )

    assert resolved.start_date == "2027-01-01"
    assert resolved.end_date == "2027-01-10"
    assert resolved.dates_assumed is False
    assert resolved.duration_days == 9


def test_computes_end_date_from_start_plus_duration():
    resolved = resolve_dates(
        TripDetails(destination="Japan", start_date="2027-01-01", duration_days=5)
    )

    assert resolved.end_date == "2027-01-06"
    assert resolved.dates_assumed is False


def test_defaults_duration_when_only_dates_missing_entirely():
    resolved = resolve_dates(TripDetails(destination="Japan"))

    start = datetime.fromisoformat(resolved.start_date).date()
    end = datetime.fromisoformat(resolved.end_date).date()
    assert (end - start).days == 7
    assert resolved.dates_assumed is True
