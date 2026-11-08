"""Request bodies for the platform API. Responses are plain dicts from the
repo layer (FastAPI serializes datetimes/Decimals), so only inputs — the
part that needs validation — are modeled here."""
import re
from datetime import date, datetime, timedelta, timezone
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator, model_validator

_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
_HEX_COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
# E.164: leading +, then a non-zero digit, then up to 14 more digits — a
# bare local number with no country code (e.g. "0545440637") never matches,
# which is exactly the shape that used to silently break WhatsApp sends
# downstream (see app/platform/whatsapp_gateway.py, which requires Meta's
# international `wa_id` format).
_PHONE_RE = re.compile(r"^\+[1-9]\d{6,14}$")


def _email(value: str) -> str:
    value = value.strip().lower()
    if not _EMAIL_RE.match(value) or len(value) > 254:
        raise ValueError("Enter a valid email address.")
    return value


def _phone(value: str) -> str:
    # Strip human formatting (spaces, dashes, dots, parens) — the PhoneInput
    # component on the frontend already sends clean E.164, but this also
    # accepts a manually-typed "+1 555 010 0000"-style number.
    value = re.sub(r"[\s.\-()]", "", value.strip())
    if not _PHONE_RE.match(value):
        raise ValueError("Enter a valid phone number, including the country code (e.g. +971501234567).")
    return value


def _optional_phone(value: str | None) -> str | None:
    if value is None:
        return None
    value = value.strip()
    if not value:
        return None
    return _phone(value)


def _optional_email(value: str | None) -> str | None:
    if value is None:
        return None
    value = value.strip()
    if not value:
        return None
    return _email(value)


def _optional_url(value: str | None) -> str | None:
    if value is None:
        return None
    value = value.strip()
    if not value:
        return None
    if not re.match(r"^https?://", value, re.IGNORECASE):
        value = "https://" + value
    if len(value) > 500 or " " in value:
        raise ValueError("Enter a valid URL.")
    return value


_COMMON_PASSWORDS = frozenset({
    "password", "password1", "password12", "password123", "passw0rd", "qwerty", "qwertyuiop", "qwerty123",
    "letmein", "welcome", "welcome1", "welcome123", "admin", "administrator", "iloveyou", "monkey", "dragon",
    "abc123", "abcd1234", "abcdefgh", "11111111", "1234567890", "123456789", "12345678", "0123456789",
    "changeme", "trustno1", "football", "baseball", "sunshine", "princess", "superman", "travel", "tripplanner",
})


def _password(value: str) -> str:
    if len(value) < 10:
        raise ValueError("Password must be at least 10 characters.")
    if len(value) > 200:
        raise ValueError("Password is too long.")
    lowered = value.lower()
    if lowered in _COMMON_PASSWORDS or len(set(lowered)) < 4:
        raise ValueError("That password is too easy to guess — choose something less common.")
    if value.isdigit() or value.isalpha():
        raise ValueError("Mix letters with numbers or symbols.")
    return value


# --- auth ---------------------------------------------------------------------

class LoginRequest(BaseModel):
    email: str
    password: str

    @field_validator("email")
    @classmethod
    def _v_email(cls, v: str) -> str:
        return v.strip().lower()


class SignupRequest(BaseModel):
    agency_name: str = Field(min_length=2, max_length=120)
    website: str = Field(min_length=3, max_length=500)
    contact_phone: str = Field(min_length=5, max_length=40)
    full_name: str = Field(min_length=2, max_length=120)
    email: str
    password: str

    _v_email = field_validator("email")(classmethod(lambda cls, v: _email(v)))
    _v_password = field_validator("password")(classmethod(lambda cls, v: _password(v)))

    @field_validator("website")
    @classmethod
    def _v_website(cls, v: str) -> str:
        url = _optional_url(v)
        if not url:
            raise ValueError("Enter your agency website.")
        return url

    @field_validator("contact_phone")
    @classmethod
    def _v_phone(cls, v: str) -> str:
        return _phone(v)


# --- agency dashboard -----------------------------------------------------------

LeadStatus = Literal["new", "contacted", "quoted", "booked", "lost"]


class LeadUpdate(BaseModel):
    status: LeadStatus | None = None
    notes: str | None = Field(default=None, max_length=5000)
    # Lets an agency fix a lead's phone number after the fact — e.g. one
    # captured without a country code (see PhoneInput.tsx), which would
    # otherwise permanently fail WhatsApp sends with no way to recover.
    phone: str | None = Field(default=None, max_length=40)
    # Set alongside status="booked" to record the deal value and trigger a
    # one-off platform commission invoice (see repo.update_agency_lead) —
    # optional, so marking a lead booked without a value still works and
    # simply charges no commission.
    booking_value_cents: int | None = Field(default=None, ge=0, le=1_000_000_000)
    booking_currency: str = Field(default="USD", min_length=3, max_length=3)

    _v_phone = field_validator("phone")(classmethod(lambda cls, v: _optional_phone(v)))

    @field_validator("booking_currency")
    @classmethod
    def _v_booking_currency(cls, v: str) -> str:
        return v.upper()


DemoRequestStatus = Literal["new", "contacted", "scheduled", "completed", "dismissed"]


class DemoRequestUpdate(BaseModel):
    status: DemoRequestStatus


class WhatsAppReplySend(BaseModel):
    text: str = Field(min_length=1, max_length=4000)


class ProposalSend(BaseModel):
    """The frontend already holds the full proposal object returned by
    POST /leads/{id}/proposals (nothing is persisted server-side between
    generating proposals and sending one) — this just carries it back so
    the PDF can be built without regenerating or re-fetching anything."""
    destination: str = Field(min_length=1, max_length=200)
    label: str = Field(min_length=1, max_length=40)
    title: str = Field(min_length=1, max_length=200)
    pitch: str = Field(default="", max_length=2000)
    total_price: float = Field(ge=0)
    currency: str = Field(min_length=3, max_length=3)
    flight: dict | None = None
    hotel: dict | None = None
    itinerary_text: str = Field(default="", max_length=20000)


class ProposalSendEmail(ProposalSend):
    """Same payload as ProposalSend, sent over email instead of WhatsApp
    (routers/agency.py's send_lead_proposal_email). `to_email` is optional
    — omit it to use the lead's email on file."""
    to_email: str | None = None
    _v_email = field_validator("to_email")(classmethod(lambda cls, v: _optional_email(v)))


class ProposalSendAll(BaseModel):
    """Same idea as ProposalSend, but for every tier at once — one PDF per
    tier, bundled into a single WhatsApp message so the traveler can
    compare Budget/Comfort/Premium side by side instead of getting three
    separate messages."""
    destination: str = Field(min_length=1, max_length=200)
    proposals: list[ProposalSend] = Field(min_length=1, max_length=5)


class ProposalBlock(BaseModel):
    """One entry in a custom proposal's content — a small page-builder
    shape (see schema.sql's custom_proposals.blocks) rather than a rigid
    per-field schema, so an agency can freely mix prose, photos and links
    in whatever order tells the best story for that trip."""
    type: Literal["text", "image", "link"]
    text: str = Field(default="", max_length=20000)
    image_url: str = Field(default="", max_length=2000)
    label: str = Field(default="", max_length=200)
    url: str = Field(default="", max_length=2000)

    @model_validator(mode="after")
    def _require_content_for_type(self) -> "ProposalBlock":
        if self.type == "text" and not self.text.strip():
            raise ValueError("A text block needs some text.")
        if self.type == "image" and not self.image_url.strip():
            raise ValueError("An image block needs an uploaded image.")
        if self.type == "link" and not self.url.strip():
            raise ValueError("A link block needs a URL.")
        return self


class CustomProposalCreate(BaseModel):
    lead_id: int | None = None
    title: str = Field(min_length=1, max_length=200)
    destination: str = Field(default="", max_length=200)
    cover_image_url: str = Field(default="", max_length=2000)
    price: float | None = Field(default=None, ge=0)
    currency: str = Field(default="USD", min_length=3, max_length=3)
    # A real `date`, not `str` — asyncpg needs an actual date/datetime
    # object for a DATE column parameter (it has no implicit ISO-string
    # parsing like some drivers do), so leaving this as `str` let a
    # plain "2026-01-15" reach the database and crash with "'str' object
    # has no attribute 'toordinal'". Pydantic parses the "YYYY-MM-DD"
    # JSON string the frontend sends into a proper `date` for free.
    valid_until: date | None = None
    summary: str = Field(default="", max_length=4000)
    blocks: list[ProposalBlock] = Field(default_factory=list, max_length=60)
    is_template: bool = False


class CustomProposalUpdate(BaseModel):
    """Every field optional (PATCH semantics) — `exclude_unset` at the
    router layer means only fields the agency actually touched get
    written, same convention as ProfileUpdate/AgencySettingsUpdate."""
    lead_id: int | None = None
    title: str | None = Field(default=None, min_length=1, max_length=200)
    destination: str | None = Field(default=None, max_length=200)
    cover_image_url: str | None = Field(default=None, max_length=2000)
    price: float | None = Field(default=None, ge=0)
    currency: str | None = Field(default=None, min_length=3, max_length=3)
    valid_until: date | None = None
    summary: str | None = Field(default=None, max_length=4000)
    blocks: list[ProposalBlock] | None = Field(default=None, max_length=60)
    is_template: bool | None = None


class ProposalAiAssistRequest(BaseModel):
    """Freeform "write/improve this text" assist, used from both the
    summary field and any individual text block in the custom-proposal
    editor — see routers/agency.py's proposal_ai_assist."""
    brief: str = Field(min_length=1, max_length=1000)
    current_text: str = Field(default="", max_length=20000)


class ProposalSendEmailRequest(BaseModel):
    """`to_email` is optional — omit it to use the linked lead's email on
    file; required if the proposal has no lead (or the lead has no
    email)."""
    to_email: str | None = None
    _v_email = field_validator("to_email")(classmethod(lambda cls, v: _optional_email(v)))


class ProposalSendWhatsAppRequest(BaseModel):
    """`to_phone` is optional for the same reason as ProposalSendEmailRequest
    — lets an agency send a custom proposal to a traveler who isn't a lead
    yet (or whose lead record has no phone on file)."""
    to_phone: str | None = None
    _v_phone = field_validator("to_phone")(classmethod(lambda cls, v: _optional_phone(v)))


class TripPlanFlightDetail(BaseModel):
    """A hand-typed or AI-selected flight — loose enough to cover one-way,
    round-trip or multi-leg without a rigid per-segment schema (an agency
    typing this by hand shouldn't have to fight a form for a codeshare).
    The `return_*` fields are optional and only meaningful for a round
    trip — blank for a one-way flight, same convention as every other
    optional field here."""
    airline: str = Field(default="", max_length=200)
    flight_number: str = Field(default="", max_length=50)
    departure: str = Field(default="", max_length=200)
    arrival: str = Field(default="", max_length=200)
    depart_at: str = Field(default="", max_length=100)
    arrive_at: str = Field(default="", max_length=100)
    price: float | None = Field(default=None, ge=0)
    notes: str = Field(default="", max_length=2000)
    return_airline: str = Field(default="", max_length=200)
    return_flight_number: str = Field(default="", max_length=50)
    return_departure: str = Field(default="", max_length=200)
    return_arrival: str = Field(default="", max_length=200)
    return_depart_at: str = Field(default="", max_length=100)
    return_arrive_at: str = Field(default="", max_length=100)


class TripPlanHotelDetail(BaseModel):
    name: str = Field(default="", max_length=200)
    address: str = Field(default="", max_length=400)
    rating: float | None = Field(default=None, ge=0, le=5)
    nights: int | None = Field(default=None, ge=0)
    price_per_night: float | None = Field(default=None, ge=0)
    notes: str = Field(default="", max_length=2000)


class TripPlanCreate(BaseModel):
    lead_id: int | None = None
    title: str = Field(min_length=1, max_length=200)
    origin: str = Field(default="", max_length=200)
    destination: str = Field(default="", max_length=200)
    start_date: date | None = None
    end_date: date | None = None
    adults: int = Field(default=1, ge=1, le=20)
    budget: float | None = Field(default=None, ge=0)
    currency: str = Field(default="USD", min_length=3, max_length=3)
    cover_image_url: str = Field(default="", max_length=2000)
    summary: str = Field(default="", max_length=4000)
    itinerary_text: str = Field(default="", max_length=40000)
    flight: TripPlanFlightDetail | None = None
    hotel: TripPlanHotelDetail | None = None
    total_price: float | None = Field(default=None, ge=0)
    is_template: bool = False


class TripPlanUpdate(BaseModel):
    """PATCH semantics — only fields the agency actually touched are
    written (see router's `exclude_unset=True`)."""
    lead_id: int | None = None
    title: str | None = Field(default=None, min_length=1, max_length=200)
    origin: str | None = Field(default=None, max_length=200)
    destination: str | None = Field(default=None, max_length=200)
    start_date: date | None = None
    end_date: date | None = None
    adults: int | None = Field(default=None, ge=1, le=20)
    budget: float | None = Field(default=None, ge=0)
    currency: str | None = Field(default=None, min_length=3, max_length=3)
    cover_image_url: str | None = Field(default=None, max_length=2000)
    summary: str | None = Field(default=None, max_length=4000)
    itinerary_text: str | None = Field(default=None, max_length=40000)
    flight: TripPlanFlightDetail | None = None
    hotel: TripPlanHotelDetail | None = None
    total_price: float | None = Field(default=None, ge=0)
    is_template: bool | None = None


class TripPlanAiGenerateRequest(BaseModel):
    """Structured trip parameters handed to the same itinerary-drafting
    step the client-facing chat planner uses (app/agents/itinerary.py),
    bypassing the conversational graph entirely — this is an agency
    asking for one finished draft, not a back-and-forth chat. Returns a
    TripPlanCreate-shaped draft the agency reviews/edits before saving,
    never writes to the database itself."""
    origin: str = Field(default="", max_length=200)
    destination: str = Field(min_length=1, max_length=200)
    start_date: date | None = None
    end_date: date | None = None
    adults: int = Field(default=1, ge=1, le=20)
    budget: float | None = Field(default=None, ge=0)
    currency: str = Field(default="USD", min_length=3, max_length=3)
    preferences: str = Field(default="", max_length=1000)
    wants_flights: bool = True
    wants_hotels: bool = True


class TripPlanFromPlannerRequest(BaseModel):
    """Saves the result of a conversational agency-ai-planner session (see
    routers/agency_planner.py) as a trip plan — the raw `trip_request`/
    `selected_flight`/`selected_hotel`/itinerary text straight from that
    turn's "approval" interrupt payload, converted the same way
    ai_generate_trip_plan's one-shot path does (see
    trip_plans.trip_plan_fields_from_planner)."""
    lead_id: int | None = None
    is_template: bool = False
    trip_request: dict[str, Any] = Field(default_factory=dict)
    selected_flight: dict[str, Any] | None = None
    selected_hotel: dict[str, Any] | None = None
    itinerary_text: str = Field(default="", max_length=40000)


class ProposalGenerateFromPlannerRequest(BaseModel):
    """Drafts priced proposal tiers directly from a live agency-planner
    chat session's "approval" step — `flight_options`/`hotel_options` are
    the same already-labeled `all_flight_options`/`all_hotel_options`
    lists the approval card already holds client-side (see
    AgencyApprovalCard's reselect grids), so this needs no DB lookup or
    re-search, unlike generate_lead_proposals which reads a lead's stored
    search result."""
    trip_request: dict[str, Any] = Field(default_factory=dict)
    flight_options: list[dict[str, Any]] = Field(default_factory=list, max_length=20)
    hotel_options: list[dict[str, Any]] = Field(default_factory=list, max_length=20)


class ProposalTierSaveRequest(BaseModel):
    """Persists one AI-drafted proposal tier (from the live proposal
    planner chat) as a trip plan — reuses the exact same TripPlanCreate/
    create_trip_plan pipeline as TripPlanFromPlannerRequest, just with the
    tier's own authoritative label/title/pitch/price instead of the
    generically-derived ones trip_plan_fields_from_planner would otherwise
    produce."""
    lead_id: int | None = None
    trip_request: dict[str, Any] = Field(default_factory=dict)
    label: str = Field(min_length=1, max_length=40)
    title: str = Field(min_length=1, max_length=200)
    pitch: str = Field(default="", max_length=2000)
    total_price: float = Field(ge=0)
    currency: str = Field(min_length=3, max_length=3)
    flight: dict[str, Any] | None = None
    hotel: dict[str, Any] | None = None
    itinerary_text: str = Field(default="", max_length=20000)
    is_template: bool = False


class ProposalTierSaveFromLeadRequest(BaseModel):
    """Same idea as ProposalTierSaveRequest, for a tier drafted from a
    lead's own stored search (generate_lead_proposals) rather than a live
    planner chat — the lead's trip_request is looked up server-side
    (routers/agency.py's save_lead_proposal_tier), so the frontend doesn't
    need to carry it."""
    is_template: bool = False
    label: str = Field(min_length=1, max_length=40)
    title: str = Field(min_length=1, max_length=200)
    pitch: str = Field(default="", max_length=2000)
    total_price: float = Field(ge=0)
    currency: str = Field(min_length=3, max_length=3)
    flight: dict[str, Any] | None = None
    hotel: dict[str, Any] | None = None
    itinerary_text: str = Field(default="", max_length=20000)


class TripPlanAiFromTextRequest(BaseModel):
    """Free-text version of TripPlanAiGenerateRequest — "Plan a 7-day trip
    to Japan" instead of filling in a form. The AI parses structured
    details (destination, dates, party size, budget, preferences) from
    the sentence, resolving any missing dates the same way the client-
    facing chat planner does, then drafts exactly like ai_generate_trip_plan.
    `wants_flights`/`wants_hotels` are an explicit override from the form's
    own toggles — previously only inferred from the sentence itself (e.g.
    "...and a hotel" vs not), which meant a plain "Plan a trip to X"
    silently always got a hotel auto-filled with no way to say otherwise;
    now the toggles always win when given."""
    request: str = Field(min_length=1, max_length=1000)
    wants_flights: bool = True
    wants_hotels: bool = True


class TripPlanItineraryAssistRequest(BaseModel):
    """Drafts/revises just the day-by-day itinerary field from whatever
    else is already filled in on the trip plan form — no flight/hotel
    search (contrast with TripPlanAiGenerateRequest, which searches from
    scratch). See routers/agency.py's trip_plan_itinerary_assist."""
    title: str = Field(default="", max_length=200)
    origin: str = Field(default="", max_length=200)
    destination: str = Field(min_length=1, max_length=200)
    start_date: date | None = None
    end_date: date | None = None
    adults: int = Field(default=1, ge=1, le=20)
    summary: str = Field(default="", max_length=4000)
    flight: TripPlanFlightDetail | None = None
    hotel: TripPlanHotelDetail | None = None
    brief: str = Field(default="", max_length=1000)
    current_itinerary: str = Field(default="", max_length=40000)


class TripPlanSendEmailRequest(BaseModel):
    to_email: str | None = None
    _v_email = field_validator("to_email")(classmethod(lambda cls, v: _optional_email(v)))


class TripPlanSendWhatsAppRequest(BaseModel):
    to_phone: str | None = None
    _v_phone = field_validator("to_phone")(classmethod(lambda cls, v: _optional_phone(v)))


class TripSearchFollowUpRequest(BaseModel):
    """A nudge about a traveler-generated trip search (see routers/
    agency.py's send_trip_search_followup) — `to_email`/`to_phone` are
    optional overrides, falling back to the linked lead's own contact on
    file (many of these searches have none at all, since a lead is only
    captured at PDF-download time; in that case BOTH this and the lead
    fallback are empty and the request 422s)."""
    channel: Literal["email", "whatsapp"]
    to_email: str | None = None
    to_phone: str | None = None
    _v_email = field_validator("to_email")(classmethod(lambda cls, v: _optional_email(v)))
    _v_phone = field_validator("to_phone")(classmethod(lambda cls, v: _optional_phone(v)))


def _v_gallery(v: list[str]) -> list[str]:
    # Entries are our own storage.save_bytes() URLs (from the upload
    # endpoint), not user-typed text, so no URL normalization is needed —
    # just bound the count and drop anything blank/duplicate.
    seen: list[str] = []
    for u in v:
        u = (u or "").strip()
        if u and u not in seen:
            seen.append(u)
    return seen[:10]


class PackageCreate(BaseModel):
    title: str = Field(min_length=3, max_length=140)
    destination: str = Field(min_length=2, max_length=120)
    duration_days: int = Field(ge=1, le=90)
    price: float = Field(ge=0, le=10_000_000)
    currency: str = Field(default="USD", min_length=3, max_length=3)
    summary: str = Field(min_length=10, max_length=2000)
    highlights: list[str] = Field(default_factory=list, max_length=12)
    image_url: str | None = None
    gallery_urls: list[str] = Field(default_factory=list, max_length=10)

    _v_image = field_validator("image_url")(classmethod(lambda cls, v: _optional_url(v)))
    _v_gallery_urls = field_validator("gallery_urls")(classmethod(lambda cls, v: _v_gallery(v)))

    @field_validator("currency")
    @classmethod
    def _v_currency(cls, v: str) -> str:
        return v.upper()

    @field_validator("highlights")
    @classmethod
    def _v_highlights(cls, v: list[str]) -> list[str]:
        return [h.strip()[:160] for h in v if h and h.strip()]


class PackageUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=3, max_length=140)
    destination: str | None = Field(default=None, min_length=2, max_length=120)
    duration_days: int | None = Field(default=None, ge=1, le=90)
    price: float | None = Field(default=None, ge=0, le=10_000_000)
    currency: str | None = Field(default=None, min_length=3, max_length=3)
    summary: str | None = Field(default=None, min_length=10, max_length=2000)
    highlights: list[str] | None = Field(default=None, max_length=12)
    image_url: str | None = None
    gallery_urls: list[str] | None = Field(default=None, max_length=10)

    _v_image = field_validator("image_url")(classmethod(lambda cls, v: _optional_url(v)))
    _v_gallery_urls = field_validator("gallery_urls")(classmethod(lambda cls, v: None if v is None else _v_gallery(v)))

    @field_validator("currency")
    @classmethod
    def _v_currency(cls, v: str | None) -> str | None:
        return v.upper() if v else v

    @field_validator("highlights")
    @classmethod
    def _v_highlights(cls, v: list[str] | None) -> list[str] | None:
        return None if v is None else [h.strip()[:160] for h in v if h and h.strip()]


class PackageAiCopyRequest(BaseModel):
    """Generates a summary + highlights from what the agency has already
    typed (used by the package form's "Generate with AI" action) — never
    invents facts like price/duration on its own; those come from the form."""
    title: str = Field(min_length=2, max_length=140)
    destination: str = Field(min_length=2, max_length=120)
    duration_days: int = Field(ge=1, le=90)
    notes: str | None = Field(default=None, max_length=500, description="Rough notes/keywords to steer the copy")


class CheckoutRequest(BaseModel):
    plan_id: int


class AgencySettingsUpdate(BaseModel):
    """Contact email is deliberately absent — it's the agency's login
    identity (and how the platform team reaches them), so it can't be
    self-changed here; only the super admin can change it, via
    AdminAgencyUpdate, as a deliberate account-recovery/verification
    control."""
    name: str | None = Field(default=None, min_length=2, max_length=120)
    contact_phone: str | None = Field(default=None, max_length=40)
    website: str | None = None
    brand_color: str | None = None
    logo_url: str | None = None
    default_language: Literal["en", "ar"] | None = None
    notify_new_leads: bool | None = None
    # Where the "new lead" email goes — falls back to contact_email in
    # notifications.notify_new_lead when left blank.
    lead_notification_email: str | None = Field(default=None, max_length=254)
    # What currency travelers see prices in on this agency's planner —
    # display-only conversion (see app/tools/currency.py), never changes
    # what currency a booking actually charges.
    display_currency: str | None = Field(default=None, min_length=3, max_length=3)

    _v_phone = field_validator("contact_phone")(classmethod(lambda cls, v: _optional_phone(v)))

    @field_validator("display_currency")
    @classmethod
    def _v_display_currency(cls, v: str | None) -> str | None:
        return v.upper() if v else v

    @field_validator("brand_color")
    @classmethod
    def _v_color(cls, v: str | None) -> str | None:
        if v is None:
            return None
        if not _HEX_COLOR_RE.match(v):
            raise ValueError("Brand colour must be a hex colour like #d6136c.")
        return v.lower()

    _v_website = field_validator("website")(classmethod(lambda cls, v: _optional_url(v)))
    _v_logo = field_validator("logo_url")(classmethod(lambda cls, v: _optional_url(v)))
    _v_lead_email = field_validator("lead_notification_email")(classmethod(lambda cls, v: _optional_email(v)))


class WhatsAppChannelConnect(BaseModel):
    """Self-service "connect your WhatsApp number" — the agency gets these
    values from their own Meta Business/App dashboard (see the setup guide
    linked in the settings UI) and pastes them in here. access_token is
    encrypted before it's ever written to Postgres (app/platform/crypto.py).

    access_token/app_secret are optional here so the settings UI can offer
    an "Edit" flow (change the phone number ID or display name without
    re-entering a secret the frontend never gets to see again — see
    repo.public_whatsapp_channel, which never echoes either back) — but
    routers/agency.py's connect_whatsapp_channel requires both when there's
    no existing channel to fall back on, so a first-time connect still
    can't skip them. app_secret, when it IS provided, still can't be
    skipped down to nothing on a channel that never had one: the inbound
    webhook (routers/whatsapp.py) only verifies Meta's
    X-Hub-Signature-256 header when a channel has one on file — a channel
    connected without it would accept any POST claiming to be from that
    phone_number_id with zero signature check, letting an attacker inject
    fake inbound messages/leads for that agency."""
    phone_number_id: str = Field(min_length=5, max_length=40)
    access_token: str | None = Field(default=None, max_length=4000)
    waba_id: str | None = Field(default=None, max_length=40)
    display_phone_number: str | None = Field(default=None, max_length=40)
    app_secret: str | None = Field(default=None, max_length=200)

    @field_validator("access_token")
    @classmethod
    def _v_access_token(cls, v: str | None) -> str | None:
        v = (v or "").strip() or None
        if v is not None and len(v) < 10:
            raise ValueError("Access token looks too short to be valid.")
        return v

    @field_validator("app_secret")
    @classmethod
    def _v_app_secret(cls, v: str | None) -> str | None:
        v = (v or "").strip() or None
        if v is not None and len(v) < 10:
            raise ValueError("App secret looks too short to be valid.")
        return v


class WhatsAppRequestCreate(BaseModel):
    note: str | None = Field(default=None, max_length=1000)


class WhatsAppTestMessage(BaseModel):
    """"Send test message" from the settings UI — delivered to the
    admin's own phone (not the connected business number itself; Meta's
    API has no "message yourself" concept), using whichever
    phone_number_id/access_token are already on file for this agency, so
    a successful send is real proof the stored credentials actually
    work, not just that they were accepted at connect-time."""
    to: str

    _v_to = field_validator("to")(classmethod(lambda cls, v: _phone(v)))


class TeamMemberCreate(BaseModel):
    full_name: str = Field(min_length=2, max_length=120)
    email: str
    password: str
    role: Literal["agency_admin", "agency_agent"] = "agency_agent"

    _v_email = field_validator("email")(classmethod(lambda cls, v: _email(v)))
    _v_password = field_validator("password")(classmethod(lambda cls, v: _password(v)))


class ActiveToggle(BaseModel):
    is_active: bool


# --- super admin ----------------------------------------------------------------

class AdminAgencyCreate(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    contact_email: str
    contact_phone: str | None = Field(default=None, max_length=40)
    website: str | None = None
    owner_full_name: str = Field(min_length=2, max_length=120)
    owner_email: str
    owner_password: str
    activate: bool = True

    _v_contact = field_validator("contact_email")(classmethod(lambda cls, v: _email(v)))
    _v_owner = field_validator("owner_email")(classmethod(lambda cls, v: _email(v)))
    _v_password = field_validator("owner_password")(classmethod(lambda cls, v: _password(v)))
    _v_website = field_validator("website")(classmethod(lambda cls, v: _optional_url(v)))
    _v_phone = field_validator("contact_phone")(classmethod(lambda cls, v: _optional_phone(v)))


class AdminAgencyUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=2, max_length=120)
    contact_email: str | None = None
    contact_phone: str | None = Field(default=None, max_length=40)
    website: str | None = None
    status: Literal["pending", "active", "suspended"] | None = None
    default_language: Literal["en", "ar"] | None = None
    # Deliberately absent from AgencySettingsUpdate — an agency can't turn
    # its own features on/off, only a super admin can (see
    # deps.require_feature, deps.AGENCY_FEATURE_KEYS). Must name EXACTLY
    # the known feature set (no more, no fewer) so the stored JSON can
    # never silently drift from what the rest of the app actually checks.
    enabled_features: dict[str, bool] | None = None
    plan_id: int | None = None
    clear_plan: bool = False
    # Deliberately absent from AgencySettingsUpdate too — whether an agency
    # can request refunds at all is an explicit allowlist only a super
    # admin controls (see app/platform/routers/agency.py's refund
    # endpoints, which check this before even quoting a refund).
    refund_eligible: bool | None = None
    # Commissions are deliberately not editable here: they have their own validated, audited endpoints (platform/commission_policy.py: Super Admin only).

    @field_validator("contact_email")
    @classmethod
    def _v_email(cls, v: str | None) -> str | None:
        return _email(v) if v else None

    _v_website = field_validator("website")(classmethod(lambda cls, v: _optional_url(v)))
    _v_phone = field_validator("contact_phone")(classmethod(lambda cls, v: _optional_phone(v)))

    @field_validator("enabled_features")
    @classmethod
    def _v_enabled_features(cls, v: dict[str, bool] | None) -> dict[str, bool] | None:
        if v is None:
            return None
        from app.platform.deps import AGENCY_FEATURE_KEYS  # local import: deps imports nothing from here, but avoids any future cycle

        if set(v.keys()) != AGENCY_FEATURE_KEYS:
            raise ValueError(f"enabled_features must set exactly these keys: {sorted(AGENCY_FEATURE_KEYS)}")
        return v


class CreditAdjust(BaseModel):
    delta: int = Field(ge=-1_000_000, le=1_000_000)
    reason: str = Field(min_length=3, max_length=200)

    @field_validator("delta")
    @classmethod
    def _v_delta(cls, v: int) -> int:
        if v == 0:
            raise ValueError("Adjustment can't be zero.")
        return v


class PasswordReset(BaseModel):
    new_password: str

    _v_password = field_validator("new_password")(classmethod(lambda cls, v: _password(v)))


class ProfileUpdate(BaseModel):
    """Self-service "my account" edit — see app/platform/repo.py's
    _OWN_PROFILE_UPDATABLE for why this is deliberately narrower than
    AdminAgencyUpdate/AgencySettingsUpdate (no email/role here)."""
    full_name: str | None = Field(default=None, min_length=2, max_length=120)
    avatar_url: str | None = None

    _v_avatar = field_validator("avatar_url")(classmethod(lambda cls, v: _optional_url(v)))


class ForgotPasswordRequest(BaseModel):
    email: str

    @field_validator("email")
    @classmethod
    def _v_email(cls, v: str) -> str:
        return v.strip().lower()


class ResetPasswordRequest(BaseModel):
    token: str
    new_password: str

    _v_new_password = field_validator("new_password")(classmethod(lambda cls, v: _password(v)))


class ChangePasswordRequest(BaseModel):
    """Changing your OWN password — unlike PasswordReset (an admin
    resetting someone ELSE's), this requires proving you know the current
    one, since being authenticated alone isn't proof of that."""
    current_password: str
    new_password: str

    _v_new_password = field_validator("new_password")(classmethod(lambda cls, v: _password(v)))


class PackageReview(BaseModel):
    action: Literal["approve", "reject", "remove"]
    starts_at: datetime | None = None
    ends_at: datetime | None = None
    note: str | None = Field(default=None, max_length=1000)

    @model_validator(mode="after")
    def _v_window(self):
        if self.starts_at and self.ends_at and self.ends_at <= self.starts_at:
            raise ValueError("The promotion end must be after its start.")
        return self


class PlanCreate(BaseModel):
    code: str = Field(min_length=2, max_length=60, pattern=r"^[a-z0-9-]+$")
    name: str = Field(min_length=2, max_length=80)
    billing_type: Literal["monthly", "annual", "credits"]
    price_cents: int = Field(ge=0, le=100_000_000)
    currency: str = Field(default="USD", min_length=3, max_length=3)
    included_credits: int = Field(ge=0, le=10_000_000)
    description: str = Field(default="", max_length=500)
    features: list[str] = Field(default_factory=list, max_length=20)
    is_active: bool = True
    sort_order: int = 0
    # NULL = the global platform fee / unlimited seats
    platform_fee_bps: int | None = Field(default=None, ge=0, le=2000)
    max_team_seats: int | None = Field(default=None, ge=1, le=1000)


class PlanUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=2, max_length=80)
    billing_type: Literal["monthly", "annual", "credits"] | None = None
    price_cents: int | None = Field(default=None, ge=0, le=100_000_000)
    currency: str | None = Field(default=None, min_length=3, max_length=3)
    included_credits: int | None = Field(default=None, ge=0, le=10_000_000)
    description: str | None = Field(default=None, max_length=500)
    features: list[str] | None = Field(default=None, max_length=20)
    is_active: bool | None = None
    sort_order: int | None = None
    platform_fee_bps: int | None = Field(default=None, ge=0, le=2000)
    max_team_seats: int | None = Field(default=None, ge=1, le=1000)


class InvoiceCreate(BaseModel):
    agency_id: int
    plan_id: int | None = None
    description: str | None = Field(default=None, max_length=300)
    amount_cents: int | None = Field(default=None, ge=0, le=100_000_000)
    credits: int | None = Field(default=None, ge=0, le=10_000_000)
    currency: str = Field(default="USD", min_length=3, max_length=3)

    @model_validator(mode="after")
    def _v_custom(self):
        if self.plan_id is None and (self.amount_cents is None or not self.description):
            raise ValueError("A custom invoice needs a description and an amount.")
        return self


# --- public / widget ------------------------------------------------------------

class EnquiryRequest(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    email: str
    phone: str = Field(min_length=5, max_length=40)
    travelers: int | None = Field(default=None, ge=1, le=50)
    travel_date: str | None = Field(default=None, max_length=40)
    message: str | None = Field(default=None, max_length=2000)

    _v_email = field_validator("email")(classmethod(lambda cls, v: _email(v)))
    _v_phone = field_validator("phone")(classmethod(lambda cls, v: _phone(v)))


class FlightPassengerInfo(BaseModel):
    """One traveler's details for a real Duffel order (see
    app/tools/flights.create_order) — collected at checkout, matched
    positionally to the offer's passenger_ids. Passport fields are
    optional at the schema level (not every route needs them), but
    routers/public.py's book_flight enforces them server-side whenever
    the freshly-revalidated offer's own passport_required flag is true —
    never trusting the client to have shown/required that field."""
    title: str = Field(min_length=2, max_length=10)
    gender: str = Field(min_length=1, max_length=1)
    given_name: str = Field(min_length=1, max_length=80)
    family_name: str = Field(min_length=1, max_length=80)
    born_on: str = Field(max_length=20)
    email: str
    phone_number: str = Field(min_length=5, max_length=40)
    passport_number: str | None = Field(default=None, max_length=40)
    passport_expiry: str | None = Field(default=None, max_length=20)
    passport_country: str | None = Field(default=None, min_length=2, max_length=2)

    _v_email = field_validator("email")(classmethod(lambda cls, v: _email(v)))

    @field_validator("title")
    @classmethod
    def _title(cls, v: str) -> str:
        v = v.strip().lower().rstrip(".")
        if v not in ("mr", "ms", "mrs", "miss", "dr", "mx"):
            raise ValueError("Choose a valid title.")
        return v

    @field_validator("gender")
    @classmethod
    def _gender(cls, v: str) -> str:
        v = v.strip().lower()
        if v not in ("m", "f"):
            raise ValueError("Gender must be M or F.")
        return v

    @field_validator("given_name", "family_name")
    @classmethod
    def _name(cls, v: str) -> str:
        v = " ".join(v.split())
        if not v or not re.fullmatch(r"[^\W\d_]+(?:[ '\-.][^\W\d_]+)*\.?", v, re.UNICODE):
            raise ValueError("Names may only contain letters, spaces, hyphens and apostrophes.")
        return v

    @field_validator("born_on")
    @classmethod
    def _born_on(cls, v: str) -> str:
        try:
            d = date.fromisoformat(v.strip())
        except ValueError:
            raise ValueError("Date of birth must be YYYY-MM-DD.")
        today = date.today()
        if d >= today or (today.year - d.year) > 120:
            raise ValueError("Enter a valid date of birth.")
        return d.isoformat()

    @field_validator("passport_expiry")
    @classmethod
    def _passport_expiry(cls, v: str | None) -> str | None:
        if v is None or not v.strip():
            return None
        try:
            d = date.fromisoformat(v.strip())
        except ValueError:
            raise ValueError("Passport expiry must be YYYY-MM-DD.")
        if d <= date.today() or d.year > date.today().year + 25:
            raise ValueError("Passport must not be expired.")
        return d.isoformat()

    @field_validator("passport_number")
    @classmethod
    def _passport_number(cls, v: str | None) -> str | None:
        if v is None or not v.strip():
            return None
        v = v.strip().upper()
        if not re.fullmatch(r"[A-Z0-9]{4,20}", v):
            raise ValueError("Enter a valid passport number.")
        return v


class SelectedBaggageItem(BaseModel):
    service_id: str = Field(min_length=1, max_length=80)
    quantity: int = Field(default=1, ge=1, le=10)


class FlightBookingRequest(BaseModel):
    """A traveler booking a specific flight offer straight off the public
    search results — not through the AI chat. `total_amount`/`currency`
    are what the traveler was QUOTED on the fare-options page, not what's
    blindly charged — routers/public.py's book_flight re-fetches the
    offer's live price from Duffel first and only proceeds if it still
    matches (within settings.booking_price_tolerance_bps), rejecting with
    a 409 "price changed" response otherwise. origin/destination/
    description here are just for the lead note and the payment line-item
    label.

    offer_id/passenger_ids come straight from the search/fare-options
    response the traveler picked (never re-derived), since Duffel offers
    are route+time+fare-brand specific and expire in ~30 minutes — this
    is what app/tools/flights.create_order actually books once payment
    clears (see routers/stripe_webhook.py/paddle_webhook.py), or
    immediately for a hold request (see `hold` below)."""
    name: str = Field(min_length=2, max_length=120)
    email: str
    phone: str = Field(min_length=5, max_length=40)
    # Same reasoning as flight_fare_options' Query params — this is
    # whatever the traveler typed into the search form (e.g. "Dubai
    # (DXB)"), not necessarily a bare IATA code, and is only used for
    # display/storage here (the actual booking happens against offer_id).
    origin: str = Field(min_length=2, max_length=80)
    destination: str = Field(min_length=2, max_length=80)
    departure_date: str = Field(max_length=20)
    return_date: str | None = Field(default=None, max_length=20)
    adults: int = Field(default=1, ge=1, le=9)
    total_amount: str = Field(max_length=20)
    currency: str = Field(min_length=3, max_length=3)
    offer_id: str = Field(min_length=1, max_length=80)
    passenger_ids: list[str] = Field(min_length=1, max_length=9)
    passengers: list[FlightPassengerInfo] = Field(min_length=1, max_length=9)
    # "Hold price & space, pay later" instead of paying now — only
    # actually honored if the freshly-revalidated offer's own
    # payment_requirements say this specific offer supports it (see
    # "Holding Orders and Paying Later" in Duffel's docs); a hold request
    # for an ineligible offer is rejected with a clear 422, never silently
    # downgraded to instant payment or silently granted anyway.
    hold: bool = False
    # Extra baggage picked at checkout — `service_id` must be one of this
    # SAME offer's available_services (see flights.get_offer's
    # with_services=True), re-validated and re-priced server-side against
    # a fresh fetch, never trusted for price here; only the id + how many
    # are taken from the client. Empty by default — no bag, no charge.
    selected_baggage: list[SelectedBaggageItem] = Field(default_factory=list, max_length=20)

    _v_email = field_validator("email")(classmethod(lambda cls, v: _email(v)))
    _v_phone = field_validator("phone")(classmethod(lambda cls, v: _phone(v)))


class HotelBookingRequest(BaseModel):
    """Same idea as FlightBookingRequest, for a specific hotel offer."""
    name: str = Field(min_length=2, max_length=120)
    email: str
    phone: str = Field(min_length=5, max_length=40)
    hotel_name: str = Field(min_length=1, max_length=200)
    city: str = Field(min_length=1, max_length=120)
    check_in: str = Field(max_length=20)
    check_out: str = Field(max_length=20)
    adults: int = Field(default=1, ge=1, le=9)
    total_amount: str = Field(max_length=20)
    currency: str = Field(min_length=3, max_length=3)
    # Identify the offer so the server can re-check its price with the provider; total_amount is only what the page showed.
    hotel_id: str | None = Field(default=None, max_length=120)

    _v_email = field_validator("email")(classmethod(lambda cls, v: _email(v)))
    _v_phone = field_validator("phone")(classmethod(lambda cls, v: _phone(v)))


_BUSINESS_TYPES = {"travel_agency", "independent_advisor", "travel_management_company", "travel_technology", "other"}
_INTERESTS = {
    "ai_travel_planner", "ai_sales_agent", "whatsapp_automation", "agency_website",
    "flight_hotel_booking", "complete_platform", "custom_automation",
}


class ContactMessageCreate(BaseModel):
    """The form on /contact. Free text is length-capped; the two pick-lists only accept the values the form offers."""
    name: str = Field(min_length=2, max_length=120)
    email: str
    company: str | None = Field(default=None, max_length=120)
    phone: str | None = Field(default=None, max_length=40)
    business_type: str | None = Field(default=None, max_length=40)
    interest: str | None = Field(default=None, max_length=40)
    message: str = Field(min_length=10, max_length=3000)
    # Honeypot: real visitors never see or fill this; bots do. Anything in it is dropped silently.
    website: str | None = Field(default=None, max_length=200)

    _v_email = field_validator("email")(classmethod(lambda cls, v: _email(v)))

    @field_validator("business_type")
    @classmethod
    def _v_business_type(cls, v: str | None) -> str | None:
        if v in (None, ""):
            return None
        if v not in _BUSINESS_TYPES:
            raise ValueError("Choose one of the listed business types.")
        return v

    @field_validator("interest")
    @classmethod
    def _v_interest(cls, v: str | None) -> str | None:
        if v in (None, ""):
            return None
        if v not in _INTERESTS:
            raise ValueError("Choose one of the listed interests.")
        return v


class DemoRequestCreate(BaseModel):
    """The "Request a demo" form on /for-agencies — not tied to any
    agencies row, since whoever submits it doesn't have an account yet."""
    name: str = Field(min_length=2, max_length=120)
    email: str
    phone: str = Field(min_length=5, max_length=40)
    agency_name: str | None = Field(default=None, max_length=120)
    # Legacy checkbox labels (e.g. "Mon–Fri mornings") — the form no longer
    # collects these (see preferred_at below) but the field stays accepted,
    # defaulting empty, so nothing breaks if an older client ever sends it.
    preferred_slots: list[str] = Field(default_factory=list, max_length=10)
    # The actual calendar+time slot picked client-side, in UTC — see
    # notifications.py, which turns this into a one-click Google Calendar
    # (and therefore Google Meet) invite link for whoever reviews the
    # request. None means the visitor skipped picking a time.
    preferred_at: datetime | None = None
    timezone: str | None = Field(default=None, max_length=60)
    notes: str | None = Field(default=None, max_length=1000)

    _v_email = field_validator("email")(classmethod(lambda cls, v: _email(v)))
    _v_phone = field_validator("phone")(classmethod(lambda cls, v: _phone(v)))

    @field_validator("preferred_slots")
    @classmethod
    def _v_slots(cls, v: list[str]) -> list[str]:
        return [s.strip()[:60] for s in v if s.strip()]

    @field_validator("preferred_at")
    @classmethod
    def _v_preferred_at(cls, v: datetime | None) -> datetime | None:
        if v is None:
            return None
        if v.tzinfo is None:
            v = v.replace(tzinfo=timezone.utc)
        now = datetime.now(timezone.utc)
        if v < now - timedelta(minutes=5):
            raise ValueError("Pick a time in the future.")
        if v > now + timedelta(days=90):
            raise ValueError("Pick a time within the next 90 days.")
        return v


class PriceAlertCreate(BaseModel):
    """"Notify me if this gets cheaper" from a Popular Searches preview
    card (see repo.create_price_alert) — exactly one of (origin +
    destination) or city is expected, matching kind, but enforcing that
    precisely isn't worth the complexity here: public.py just stores
    whichever of the two the frontend sent for that kind."""
    kind: str = Field(pattern="^(flight|hotel)$")
    origin: str | None = Field(default=None, max_length=80)
    destination: str | None = Field(default=None, max_length=80)
    city: str | None = Field(default=None, max_length=80)
    email: str
    phone: str | None = Field(default=None, max_length=40)
    observed_price: str | None = Field(default=None, max_length=20)
    currency: str | None = Field(default=None, min_length=3, max_length=3)

    _v_email = field_validator("email")(classmethod(lambda cls, v: _email(v)))
    _v_phone = field_validator("phone")(classmethod(lambda cls, v: _optional_phone(v)))


class ProviderStatusUpdate(BaseModel):
    """Platform-wide kill switch for a third-party provider (e.g. Duffel
    Stays) — see repo.set_provider_status / app/tools/hotels.py."""
    enabled: bool
    message: str | None = Field(default=None, max_length=300)


class PaymentGatewayUpdate(BaseModel):
    """Which payment gateway new agency checkouts use — see
    repo.set_primary_payment_gateway."""
    primary: Literal["stripe", "paddle"]


class RefundRequestCreate(BaseModel):
    """An agency asking to refund one of its own paid invoices — see
    app/platform/refunds.py for eligibility and the amount calculation."""
    reason: str = Field(min_length=10, max_length=500)


class RefundReview(BaseModel):
    """A super admin approving or rejecting a pending refund request."""
    note: str | None = Field(default=None, max_length=500)


class RefundPolicyUpdate(BaseModel):
    """Admin-togglable refund policy knobs — see repo.get_refund_fee_bps
    (gateway pass-through), repo.get_refund_platform_fee_bps (Plan To
    Travel's own service fee, separate from the gateway's), and
    repo.get_refund_window_days."""
    fee_bps: int = Field(ge=0, le=10_000)
    platform_fee_bps: int = Field(ge=0, le=10_000)
    window_days: int = Field(ge=1, le=365)

class MfaCodeRequest(BaseModel):
    code: str = Field(min_length=4, max_length=32)


class MfaPasswordRequest(BaseModel):
    password: str = Field(min_length=1, max_length=200)


class MfaDisableRequest(BaseModel):
    password: str = Field(min_length=1, max_length=200)
    code: str = Field(min_length=4, max_length=32)


class MfaLoginRequest(BaseModel):
    mfa_token: str = Field(min_length=10, max_length=2000)
    code: str = Field(min_length=4, max_length=32)
