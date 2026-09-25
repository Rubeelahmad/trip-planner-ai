"""Fills in concrete start/end dates when the user only gave a trip length
(e.g. "7 days to Japan" with no dates) so every downstream tool call has a
real YYYY-MM-DD to work with."""
from datetime import datetime, timedelta, timezone

from app.agents.state import TripDetails

# Open-Meteo's free forecast API only covers roughly the next ~15 days
# (confirmed live: a request 30 days out errors as "out of allowed range").
# Default to a near-term lead time so the common "no dates given" case
# (e.g. "plan me a 7-day trip to Japan") actually gets real weather data
# instead of every request silently falling outside the forecast window.
DEFAULT_LEAD_DAYS = 7
DEFAULT_DURATION_DAYS = 7


def resolve_dates(details: TripDetails) -> TripDetails:
    resolved = details.model_copy()
    today = datetime.now(timezone.utc).date()

    if not resolved.start_date:
        resolved.start_date = (today + timedelta(days=DEFAULT_LEAD_DAYS)).isoformat()
        resolved.dates_assumed = True

    if not resolved.end_date:
        duration = resolved.duration_days or DEFAULT_DURATION_DAYS
        start = datetime.fromisoformat(resolved.start_date).date()
        resolved.end_date = (start + timedelta(days=duration)).isoformat()

    if not resolved.duration_days:
        start = datetime.fromisoformat(resolved.start_date).date()
        end = datetime.fromisoformat(resolved.end_date).date()
        resolved.duration_days = max((end - start).days, 1)

    return resolved
