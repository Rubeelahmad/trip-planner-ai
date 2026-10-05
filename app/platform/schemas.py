"""Request bodies for the platform API. Responses are plain dicts from the
repo layer (FastAPI serializes datetimes/Decimals), so only inputs — the
part that needs validation — are modeled here."""
import re
from datetime import datetime
from typing import Literal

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


def _password(value: str) -> str:
    if len(value) < 8:
        raise ValueError("Password must be at least 8 characters.")
    if len(value) > 200:
        raise ValueError("Password is too long.")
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


class ProposalSendAll(BaseModel):
    """Same idea as ProposalSend, but for every tier at once — one PDF per
    tier, bundled into a single WhatsApp message so the traveler can
    compare Budget/Comfort/Premium side by side instead of getting three
    separate messages."""
    destination: str = Field(min_length=1, max_length=200)
    proposals: list[ProposalSend] = Field(min_length=1, max_length=5)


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

    _v_phone = field_validator("contact_phone")(classmethod(lambda cls, v: _optional_phone(v)))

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


class WhatsAppChannelConnect(BaseModel):
    """Self-service "connect your WhatsApp number" — the agency gets these
    values from their own Meta Business/App dashboard (see the setup guide
    linked in the settings UI) and pastes them in here. access_token is
    encrypted before it's ever written to Postgres (app/platform/crypto.py).
    app_secret is required (not optional) because the inbound webhook
    (routers/whatsapp.py) only verifies Meta's X-Hub-Signature-256 header
    when a channel has one on file — a channel connected without it would
    accept any POST claiming to be from that phone_number_id with zero
    signature check, letting an attacker inject fake inbound
    messages/leads for that agency."""
    phone_number_id: str = Field(min_length=5, max_length=40)
    access_token: str = Field(min_length=10, max_length=4000)
    waba_id: str | None = Field(default=None, max_length=40)
    display_phone_number: str | None = Field(default=None, max_length=40)
    app_secret: str = Field(min_length=10, max_length=200)


class WhatsAppRequestCreate(BaseModel):
    note: str | None = Field(default=None, max_length=1000)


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
    plan_id: int | None = None
    clear_plan: bool = False

    @field_validator("contact_email")
    @classmethod
    def _v_email(cls, v: str | None) -> str | None:
        return _email(v) if v else None

    _v_website = field_validator("website")(classmethod(lambda cls, v: _optional_url(v)))
    _v_phone = field_validator("contact_phone")(classmethod(lambda cls, v: _optional_phone(v)))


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


class DemoRequestCreate(BaseModel):
    """The "Request a demo" form on /for-agencies — not tied to any
    agencies row, since whoever submits it doesn't have an account yet."""
    name: str = Field(min_length=2, max_length=120)
    email: str
    phone: str = Field(min_length=5, max_length=40)
    agency_name: str | None = Field(default=None, max_length=120)
    # Checkbox labels chosen client-side (e.g. "Mon–Fri mornings") — a
    # fixed, small set enforced here so this can't become an arbitrary
    # unbounded array.
    preferred_slots: list[str] = Field(default_factory=list, max_length=10)
    timezone: str | None = Field(default=None, max_length=60)
    notes: str | None = Field(default=None, max_length=1000)

    _v_email = field_validator("email")(classmethod(lambda cls, v: _email(v)))
    _v_phone = field_validator("phone")(classmethod(lambda cls, v: _phone(v)))

    @field_validator("preferred_slots")
    @classmethod
    def _v_slots(cls, v: list[str]) -> list[str]:
        return [s.strip()[:60] for s in v if s.strip()]
