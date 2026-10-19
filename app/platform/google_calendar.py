"""Fully automatic Google Meet link generation for demo calls, via the
Google Calendar API — no manual "click to add to calendar" step. Uses a
long-lived OAuth refresh token (obtained once by the platform team, see
settings.google_calendar_* in app/config.py) to mint short-lived access
tokens on demand, then creates a Calendar event with
conferenceData.createRequest so Google generates a real meet.google.com
link and returns it directly in the API response — the requester is added
as an attendee and gets Google's own invite email too. Plain httpx calls
(no google-api-python-client/google-auth SDK), consistent with this
codebase's lean style for other third-party APIs (duffel_client.py,
whatsapp_gateway.py). Best-effort: every caller treats a failure/disabled
config as "no Meet link", never as a reason to fail the demo request."""
import logging
import uuid
from datetime import timedelta, timezone

import httpx
from app.tools.http import new_client

from app.config import settings

logger = logging.getLogger("trip_planner.platform.google_calendar")

_TOKEN_URL = "https://oauth2.googleapis.com/token"
_EVENTS_URL = "https://www.googleapis.com/calendar/v3/calendars/primary/events"

# How long a demo call is assumed to run — just long enough to size the
# Calendar event; the actual call can run shorter or longer.
_DEMO_DURATION = timedelta(minutes=30)


class GoogleCalendarError(Exception):
    """Wraps any OAuth/Calendar API failure so callers don't need to know
    httpx's exception types or Google's error response shape."""


async def _get_access_token() -> str:
    try:
        async with new_client(timeout=10.0) as client:
            resp = await client.post(
                _TOKEN_URL,
                data={
                    "client_id": settings.google_calendar_client_id,
                    "client_secret": settings.google_calendar_client_secret,
                    "refresh_token": settings.google_calendar_refresh_token,
                    "grant_type": "refresh_token",
                },
            )
            resp.raise_for_status()
            token = resp.json().get("access_token")
            if not token:
                raise GoogleCalendarError("token refresh response had no access_token")
            return token
    except httpx.HTTPError as e:
        raise GoogleCalendarError(str(e)) from e


def _event_body(request: dict, *, start, end) -> dict:
    fmt = "%Y-%m-%dT%H:%M:%SZ"
    summary = f"Plan To Travel demo — {request.get('agency_name') or request['name']}"
    description_lines = [f"Demo call with {request['name']} ({request['email']}, {request['phone']})."]
    if request.get("agency_name"):
        description_lines.append(f"Agency: {request['agency_name']}")
    if request.get("notes"):
        description_lines.append(f"Notes: {request['notes']}")
    return {
        "summary": summary,
        "description": "\n".join(description_lines),
        "start": {"dateTime": start.strftime(fmt), "timeZone": "UTC"},
        "end": {"dateTime": end.strftime(fmt), "timeZone": "UTC"},
        "attendees": [{"email": request["email"], "displayName": request["name"]}],
        "conferenceData": {
            "createRequest": {
                "requestId": uuid.uuid4().hex,
                "conferenceSolutionKey": {"type": "hangoutsMeet"},
            }
        },
        "reminders": {"useDefault": True},
    }


def _extract_meet_link(event: dict) -> str | None:
    conference = event.get("conferenceData") or {}
    for entry_point in conference.get("entryPoints", []):
        if entry_point.get("entryPointType") == "video" and entry_point.get("uri"):
            return entry_point["uri"]
    return event.get("hangoutLink")


async def create_demo_meeting(request: dict) -> dict | None:
    """Creates the Calendar event + Meet link for a demo request's chosen
    time. Returns {"meet_link": ..., "event_link": ...} on success, or None
    when Google Calendar isn't configured, no time was picked yet, or the
    API call fails for any reason (network, revoked token, etc.) — callers
    fall back to showing no Meet link rather than failing the request."""
    if not settings.google_calendar_enabled:
        return None
    preferred_at = request.get("preferred_at")
    if not preferred_at:
        return None

    start = preferred_at.astimezone(timezone.utc)
    end = start + _DEMO_DURATION
    try:
        access_token = await _get_access_token()
        async with new_client(timeout=10.0) as client:
            resp = await client.post(
                _EVENTS_URL,
                params={"conferenceDataVersion": 1, "sendUpdates": "all"},
                headers={"Authorization": f"Bearer {access_token}"},
                json=_event_body(request, start=start, end=end),
            )
            resp.raise_for_status()
            event = resp.json()
    except (httpx.HTTPError, GoogleCalendarError) as e:
        logger.warning("Google Calendar event creation failed: %s", e)
        return None

    meet_link = _extract_meet_link(event)
    if not meet_link:
        logger.warning("Google Calendar event created but no Meet link was returned (event id=%s)", event.get("id"))
        return None
    return {"meet_link": meet_link, "event_link": event.get("htmlLink")}
