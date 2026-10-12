import re
from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, Field, field_validator

_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
# E.164: leading +, then a non-zero digit, then up to 14 more digits — a
# bare local number with no country code (e.g. "0545440637") never matches,
# which is exactly the shape that used to silently break WhatsApp sends
# downstream (see app/platform/whatsapp_gateway.py, which requires Meta's
# international `wa_id` format).
_PHONE_RE = re.compile(r"^\+[1-9]\d{6,14}$")


def _phone(v: str) -> str:
    # Strip human formatting (spaces, dashes, dots, parens) — the PhoneInput
    # component on the frontend already sends clean E.164, but this also
    # accepts a manually-typed "+1 555 010 0000"-style number.
    v = re.sub(r"[\s.\-()]", "", v.strip())
    if not _PHONE_RE.match(v):
        raise ValueError("Enter a valid phone number, including the country code (e.g. +971501234567).")
    return v


class TripRequest(BaseModel):
    origin: str = Field(..., description="Origin city name or IATA code, e.g. 'New York' or 'JFK'")
    destination: str = Field(..., description="Destination city name or IATA code, e.g. 'Paris'")
    start_date: str = Field(..., description="YYYY-MM-DD")
    end_date: str | None = Field(None, description="YYYY-MM-DD")
    adults: int = 1
    home_currency: str | None = Field(None, description="e.g. 'USD' — converts flight cost estimate")


class TripResponse(BaseModel):
    itinerary: str
    tool_calls: list[dict]
    mode: str
    data: dict | None = None


# --- Chat / multi-agent (LangGraph) API -------------------------------------

class CreateThreadRequest(BaseModel):
    title: str | None = None


class ThreadResponse(BaseModel):
    id: UUID
    title: str
    created_at: datetime
    updated_at: datetime


class ThreadSummary(ThreadResponse):
    last_message_preview: str | None = None


class ThreadListResponse(BaseModel):
    threads: list[ThreadSummary]


class MessageResponse(BaseModel):
    id: int
    thread_id: UUID
    role: Literal["user", "assistant", "system"]
    content: str
    metadata: dict[str, Any] = {}
    created_at: datetime


class MessagesResponse(BaseModel):
    messages: list[MessageResponse]


class TripSearchResponse(BaseModel):
    id: int
    thread_id: UUID
    query: str
    trip_request: dict[str, Any] | None = None
    flights_result: dict[str, Any] | None = None
    hotels_result: dict[str, Any] | None = None
    weather_result: dict[str, Any] | None = None
    itinerary: str | None = None
    status: Literal["pending", "awaiting_human", "completed", "failed"]
    guardrail_notes: list[str] = []
    pdf_url: str | None = None
    created_at: datetime
    completed_at: datetime | None = None


class SearchesResponse(BaseModel):
    searches: list[TripSearchResponse]


class TurnRequest(BaseModel):
    """Exactly one of `message` (a new user chat message) or `resume` (a
    reply to a pending human-in-the-loop interrupt) must be set."""
    message: str | None = None
    resume: dict[str, Any] | None = None
    # The traveler's UI language ("en"/"ar"), sent on every turn so a
    # mid-conversation language switch takes effect on the next reply —
    # drives both the LLM-written itinerary and the deterministic
    # clarifying-question templates. Defaults to English when omitted
    # (older clients, direct API callers).
    language: str | None = None


class TurnResponse(BaseModel):
    status: Literal["completed", "interrupted"]
    reply: str | None = None
    interrupt: dict[str, Any] | None = None
    trip_request: dict[str, Any] | None = None
    data: dict[str, Any] | None = None
    agent_trace: list[dict[str, Any]] = []
    guardrail_notes: list[str] = []
    blocked: bool = False
    error: bool = False
    trip_search_id: int | None = None


# --- Leads (captured before a PDF download) ----------------------------------

class LeadRequest(BaseModel):
    """`trip_search_id` is required (not just optional metadata): the
    submitter must prove ownership of that specific trip search (checked
    against their own visitor/agency headers in the router) before their
    submission is allowed to touch any lead record. Without this, anyone
    who has an agency's *publishable* key — which is meant to be public,
    embeddable on a website — could upsert arbitrary contact details
    against that agency's leads with no proof of any real interaction."""
    name: str = Field(min_length=1, max_length=140)
    email: str
    phone: str = Field(min_length=5, max_length=40)
    trip_search_id: int
    # Set once the client-generated itinerary PDF has actually finished
    # uploading (see POST /api/public/plans/{trip_search_id}/pdf) — lets
    # submit_lead email the traveler a durable link to it. Optional/best-
    # effort: if the upload hasn't completed by the time this fires, the
    # traveler still gets their lead saved and PDF downloaded locally, just
    # without the backup email this time.
    pdf_url: str | None = Field(default=None, max_length=2000)

    @field_validator("name")
    @classmethod
    def _v_trim(cls, v: str) -> str:
        return v.strip()

    @field_validator("phone")
    @classmethod
    def _v_phone(cls, v: str) -> str:
        return _phone(v)

    @field_validator("email")
    @classmethod
    def _v_email(cls, v: str) -> str:
        v = v.strip().lower()
        if not _EMAIL_RE.match(v) or len(v) > 254:
            raise ValueError("Enter a valid email address.")
        return v


class LeadResponse(BaseModel):
    lead_id: int


# --- Post-download place recommendations --------------------------------------

class PlaceRecommendationSchema(BaseModel):
    name: str
    reason: str


class RecommendationRequest(BaseModel):
    destination: str
    # Optional — when present (the itinerary's own dates), a real hotel
    # search for this same destination is included alongside the "other
    # places" suggestions. Without them, only the LLM place suggestions
    # are returned, same as before.
    start_date: str | None = None
    end_date: str | None = None
    adults: int | None = Field(default=None, ge=1, le=20)


class RecommendationResponse(BaseModel):
    recommendations: list[PlaceRecommendationSchema]
    # Raw search_hotels() result ({city, hotels: [...]} or {error: ...}) —
    # untyped like the public hotel-search endpoint already is, since it's
    # just passed straight through to the same frontend HotelsResult shape.
    hotels: dict | None = None
