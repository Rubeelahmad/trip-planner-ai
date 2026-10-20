"""The agency website configuration behind the Brand Studio.

One validated, versioned JSON document per agency (plus one per custom page). Nothing here is free-form code:
every value is a typed, bounded field, colours are hex, fonts come from an allow-list, links are checked, rich text
is a small markdown subset with HTML stripped, images are plain URLs, and section content is validated against a
registry of approved section types. The public site renders the *published* copy; the dashboard edits the *draft*.

Platform-owned content is not part of this document and cannot be put in it: the platform's legal documents, the
mandatory notices, the responsible-party disclosure and the system routes are added by the server at render time.
"""
import re
from datetime import datetime, timezone
from typing import Any
from urllib.parse import urlparse

SCHEMA_VERSION = 1

# --- allow-lists ----------------------------------------------------------------------------

# Fonts the public site may load. Names only: the frontend builds the (single, fixed) Google Fonts URL itself from
# this list, so an agency can never point it at an arbitrary stylesheet or script.
FONTS = (
    "Inter", "Playfair Display", "Merriweather", "Lora", "Poppins", "Montserrat", "DM Sans", "Raleway",
    "Cormorant Garamond", "Oswald", "Nunito", "Roboto Slab", "Source Serif 4", "Work Sans", "Space Grotesk",
    "Libre Baskerville", "Josefin Sans", "Fraunces", "Cairo", "system-ui", "Georgia",
)
DEFAULT_BODY_FONT = "Inter"
DEFAULT_HEADING_FONT = "Fraunces"

COLOR_KEYS = (
    "primary", "secondary", "accent", "heading", "text", "background", "section_background", "card_background",
    "header_background", "header_text", "footer_background", "footer_text", "link", "button_background",
    "button_text", "border", "badge",
)

SECTION_TYPES = (
    "hero", "intro", "destinations", "packages", "offers", "categories", "why_us", "services", "testimonials",
    "trust", "faq", "rich_text", "gallery", "video", "contact_cta", "whatsapp_cta", "final_cta", "partners",
    "inspiration",
)

BUILTIN_PAGES = ("home", "plan", "flights", "hotels", "packages", "popular")
BUILTIN_NAV = {
    "plan": ("/plan", "Plan with AI"), "flights": ("/flights", "Flights"), "hotels": ("/hotels", "Hotels"),
    "packages": ("/packages", "Packages"), "popular": ("/popular-searches", "Popular searches"),
}

# Slugs a custom page may never take: system routes, the booking and payment flow, dashboards, APIs, static files.
RESERVED_SLUGS = frozenset({
    "flights", "hotels", "packages", "popular-searches", "popular", "plan", "pay", "api", "admin", "agency", "login", "signup",
    "privacy", "refund-policy", "legal", "policies", "pages", "p", "tp", "for-agencies", "checkout", "booking", "bookings",
    "booking-confirmation", "confirmation", "uploads", "static", "_next", "sitemap", "robots", "favicon", "icon", "assets",
    "account", "dashboard", "auth", "oauth", "webhook", "webhooks", "health", "mcp", "docs", "home", "index",
})
_SLUG_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
_HEX_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
# Private areas a navigation or footer link must never point into.
_BLOCKED_PATH_PREFIXES = ("/agency", "/admin", "/api", "/login", "/signup", "/_next", "/uploads")
_CONTROL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
_TAG_RE = re.compile(r"<[^>]*>")
_ENTITY_JS_RE = re.compile(r"(?i)(javascript|data|vbscript)\s*:")

PRESETS: dict[str, dict] = {
    "luxury": {"label": "Luxury", "theme": {"colors": {"primary": "#b8893b", "secondary": "#1c1917", "accent": "#d4af37", "heading": "#f5f1e8", "text": "#e7e1d3", "background": "#12100e", "section_background": "#1a1714", "card_background": "#201c18", "header_background": "#12100e", "header_text": "#f5f1e8", "footer_background": "#0b0a09", "footer_text": "#cfc7b5", "link": "#d4af37", "button_background": "#b8893b", "button_text": "#12100e", "border": "#3a342b", "badge": "#d4af37"}, "heading_font": "Cormorant Garamond", "body_font": "Montserrat", "heading_weight": 600, "heading_transform": "none", "radius": 4, "card_style": "outlined", "button_style": "outline", "shadow": "none", "spacing": "spacious"}},
    "modern_minimal": {"label": "Modern minimal", "theme": {"colors": {"primary": "#111827", "secondary": "#6b7280", "accent": "#2563eb", "heading": "#111827", "text": "#374151", "background": "#ffffff", "section_background": "#f9fafb", "card_background": "#ffffff", "header_background": "#ffffff", "header_text": "#111827", "footer_background": "#f3f4f6", "footer_text": "#4b5563", "link": "#2563eb", "button_background": "#111827", "button_text": "#ffffff", "border": "#e5e7eb", "badge": "#2563eb"}, "heading_font": "Inter", "body_font": "Inter", "heading_weight": 600, "radius": 8, "card_style": "flat", "button_style": "solid", "shadow": "none", "spacing": "comfortable"}},
    "editorial": {"label": "Editorial", "theme": {"colors": {"primary": "#9a3412", "secondary": "#292524", "accent": "#c2410c", "heading": "#1c1917", "text": "#44403c", "background": "#faf7f2", "section_background": "#f3eee5", "card_background": "#ffffff", "header_background": "#faf7f2", "header_text": "#1c1917", "footer_background": "#1c1917", "footer_text": "#d6d3d1", "link": "#9a3412", "button_background": "#9a3412", "button_text": "#ffffff", "border": "#e7e0d3", "badge": "#c2410c"}, "heading_font": "Playfair Display", "body_font": "Source Serif 4", "heading_weight": 700, "radius": 2, "card_style": "flat", "button_style": "solid", "shadow": "none", "spacing": "spacious"}},
    "adventure": {"label": "Adventure", "theme": {"colors": {"primary": "#15803d", "secondary": "#1e293b", "accent": "#f59e0b", "heading": "#0f172a", "text": "#334155", "background": "#f8fafc", "section_background": "#ecfdf5", "card_background": "#ffffff", "header_background": "#14532d", "header_text": "#ffffff", "footer_background": "#0f172a", "footer_text": "#cbd5e1", "link": "#15803d", "button_background": "#f59e0b", "button_text": "#0f172a", "border": "#d1fae5", "badge": "#f59e0b"}, "heading_font": "Oswald", "body_font": "Work Sans", "heading_weight": 600, "heading_transform": "uppercase", "radius": 6, "card_style": "elevated", "button_style": "solid", "shadow": "soft", "spacing": "comfortable"}},
    "family": {"label": "Family holidays", "theme": {"colors": {"primary": "#f97316", "secondary": "#0ea5e9", "accent": "#facc15", "heading": "#1e3a8a", "text": "#334155", "background": "#fffbf5", "section_background": "#fff4e6", "card_background": "#ffffff", "header_background": "#ffffff", "header_text": "#1e3a8a", "footer_background": "#1e3a8a", "footer_text": "#e0f2fe", "link": "#0369a1", "button_background": "#f97316", "button_text": "#ffffff", "border": "#fde2c2", "badge": "#0ea5e9"}, "heading_font": "Nunito", "body_font": "Nunito", "heading_weight": 800, "radius": 20, "card_style": "elevated", "button_style": "pill", "shadow": "soft", "spacing": "comfortable"}},
    "corporate": {"label": "Corporate travel", "theme": {"colors": {"primary": "#1d4ed8", "secondary": "#0f172a", "accent": "#0891b2", "heading": "#0f172a", "text": "#334155", "background": "#ffffff", "section_background": "#f1f5f9", "card_background": "#ffffff", "header_background": "#0f172a", "header_text": "#ffffff", "footer_background": "#0f172a", "footer_text": "#cbd5e1", "link": "#1d4ed8", "button_background": "#1d4ed8", "button_text": "#ffffff", "border": "#e2e8f0", "badge": "#0891b2"}, "heading_font": "Work Sans", "body_font": "Work Sans", "heading_weight": 600, "radius": 6, "card_style": "outlined", "button_style": "solid", "shadow": "none", "spacing": "compact"}},
    "tropical": {"label": "Tropical & beach", "theme": {"colors": {"primary": "#0d9488", "secondary": "#0c4a6e", "accent": "#fb7185", "heading": "#134e4a", "text": "#334155", "background": "#f0fdfa", "section_background": "#ccfbf1", "card_background": "#ffffff", "header_background": "#ffffff", "header_text": "#134e4a", "footer_background": "#134e4a", "footer_text": "#ccfbf1", "link": "#0f766e", "button_background": "#fb7185", "button_text": "#ffffff", "border": "#99f6e4", "badge": "#fb7185"}, "heading_font": "Poppins", "body_font": "Poppins", "heading_weight": 600, "radius": 16, "card_style": "elevated", "button_style": "pill", "shadow": "soft", "spacing": "comfortable"}},
    "boutique": {"label": "Boutique travel", "theme": {"colors": {"primary": "#7c3aed", "secondary": "#4c1d95", "accent": "#f472b6", "heading": "#2e1065", "text": "#4b5563", "background": "#fdf8ff", "section_background": "#f5ecff", "card_background": "#ffffff", "header_background": "#fdf8ff", "header_text": "#2e1065", "footer_background": "#2e1065", "footer_text": "#e9d5ff", "link": "#7c3aed", "button_background": "#7c3aed", "button_text": "#ffffff", "border": "#e9d5ff", "badge": "#f472b6"}, "heading_font": "Lora", "body_font": "DM Sans", "heading_weight": 600, "radius": 10, "card_style": "outlined", "button_style": "solid", "shadow": "soft", "spacing": "spacious"}},
    "classic": {"label": "Classic professional", "theme": {"colors": {"primary": "#0f4c81", "secondary": "#1f2937", "accent": "#b45309", "heading": "#111827", "text": "#374151", "background": "#ffffff", "section_background": "#f5f7fa", "card_background": "#ffffff", "header_background": "#ffffff", "header_text": "#0f4c81", "footer_background": "#0f2a44", "footer_text": "#cbd5e1", "link": "#0f4c81", "button_background": "#0f4c81", "button_text": "#ffffff", "border": "#d9e0e8", "badge": "#b45309"}, "heading_font": "Merriweather", "body_font": "Source Serif 4", "heading_weight": 700, "radius": 6, "card_style": "outlined", "button_style": "solid", "shadow": "soft", "spacing": "comfortable"}},
    "bold": {"label": "Bold contemporary", "theme": {"colors": {"primary": "#e11d48", "secondary": "#111827", "accent": "#facc15", "heading": "#111827", "text": "#374151", "background": "#ffffff", "section_background": "#fef2f2", "card_background": "#ffffff", "header_background": "#111827", "header_text": "#ffffff", "footer_background": "#111827", "footer_text": "#e5e7eb", "link": "#e11d48", "button_background": "#e11d48", "button_text": "#ffffff", "border": "#fecdd3", "badge": "#facc15"}, "heading_font": "Space Grotesk", "body_font": "DM Sans", "heading_weight": 700, "heading_transform": "none", "radius": 12, "card_style": "elevated", "button_style": "solid", "shadow": "strong", "spacing": "comfortable"}},
}


class SiteConfigError(ValueError):
    """A configuration value is invalid; the message is shown to the agency as is."""


# --- low-level cleaners -----------------------------------------------------------------------

def clean_text(value: Any, field: str, *, max_len: int = 200, required: bool = False, multiline: bool = False) -> str:
    if value is None:
        value = ""
    if not isinstance(value, str):
        raise SiteConfigError(f"{field} must be text.")
    text = _CONTROL_RE.sub("", value)
    text = _TAG_RE.sub("", text)                      # markup is never stored, whatever the field
    if not multiline:
        text = re.sub(r"\s+", " ", text)
    text = text.strip()
    if len(text) > max_len:
        raise SiteConfigError(f"{field} is too long (limit {max_len} characters).")
    if required and not text:
        raise SiteConfigError(f"{field} is required.")
    return text


def clean_richtext(value: Any, field: str, *, max_len: int = 6000) -> str:
    """A small markdown subset: paragraphs, #/## headings, **bold**, *italic*, - lists and [text](url) links. HTML is
    stripped on the way in and the frontend renders it as React elements, never as HTML."""
    text = clean_text(value, field, max_len=max_len, multiline=True)
    for match in re.finditer(r"\[[^\]]*\]\(([^)]*)\)", text):
        clean_url(match.group(1).strip(), f"{field} link", allow_empty=False)
    return text


def clean_color(value: Any, field: str) -> str:
    if not isinstance(value, str) or not _HEX_RE.match(value.strip()):
        raise SiteConfigError(f"{field} must be a colour like #1a2b3c.")
    return value.strip().lower()


def clean_url(value: Any, field: str, *, allow_empty: bool = True, allow_relative: bool = True) -> str:
    """https links, mailto/tel, and in-site paths. Never javascript:/data:, never protocol-relative, never a link into
    the dashboards, the API or the login pages (a navigation item must not become a way around authentication)."""
    if value is None or (isinstance(value, str) and not value.strip()):
        if allow_empty:
            return ""
        raise SiteConfigError(f"{field} is required.")
    if not isinstance(value, str):
        raise SiteConfigError(f"{field} must be a link.")
    url = _CONTROL_RE.sub("", value).strip()
    if len(url) > 600 or _ENTITY_JS_RE.search(url.replace("\t", "").replace("\n", "")) and not url.lower().startswith(("mailto:", "tel:")):
        raise SiteConfigError(f"{field} isn't a valid link.")
    if url.startswith("/"):
        if not allow_relative or url.startswith("//") or "\\" in url:
            raise SiteConfigError(f"{field} isn't a valid link.")
        path = url.split("?", 1)[0].split("#", 1)[0].lower().rstrip("/") or "/"
        if any(path == p or path.startswith(p + "/") for p in _BLOCKED_PATH_PREFIXES):
            raise SiteConfigError(f"{field} can't link into a private area of the platform.")
        return url
    if url.startswith("#"):
        return url
    lowered = url.lower()
    if lowered.startswith("mailto:"):
        if not re.match(r"^mailto:[^\s@]+@[^\s@]+\.[^\s@]+$", lowered):
            raise SiteConfigError(f"{field} isn't a valid email link.")
        return url
    if lowered.startswith("tel:"):
        if not re.match(r"^tel:\+?[0-9 ()\-]{5,24}$", lowered):
            raise SiteConfigError(f"{field} isn't a valid phone link.")
        return url
    parsed = urlparse(url)
    if parsed.scheme != "https" or not parsed.netloc or " " in url:
        raise SiteConfigError(f"{field} must start with https:// (or be a page on your site).")
    return url


def clean_image(value: Any, field: str) -> str:
    """An https image URL (uploads from the media library are https or the platform's own storage path)."""
    if value is None or (isinstance(value, str) and not value.strip()):
        return ""
    if isinstance(value, str) and re.match(r"^http://(localhost|127\.0\.0\.1)(:\d+)?/[^\s]*$", value.strip()):
        return value.strip()      # a local development upload; never reachable from a real visitor's browser anyway
    url = clean_url(value, field, allow_relative=False)
    if url.lower().startswith(("mailto:", "tel:")) or url.startswith("#"):
        raise SiteConfigError(f"{field} must be an image link.")
    return url


def _choice(value: Any, field: str, options: tuple, default):
    if value is None or value == "":
        return default
    if value not in options:
        raise SiteConfigError(f"{field} must be one of: {', '.join(str(o) for o in options)}.")
    return value


def _number(value: Any, field: str, lo: float, hi: float, default: float):
    if value is None or value == "":
        return default
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise SiteConfigError(f"{field} must be a number.")
    if not lo <= value <= hi:
        raise SiteConfigError(f"{field} must be between {lo} and {hi}.")
    return value


def _bool(value: Any, default: bool = True) -> bool:
    return default if value is None else bool(value)


def _list(value: Any, field: str, max_items: int) -> list:
    if value is None:
        return []
    if not isinstance(value, list):
        raise SiteConfigError(f"{field} must be a list.")
    if len(value) > max_items:
        raise SiteConfigError(f"{field} can have at most {max_items} entries.")
    return value


def _dict(value: Any, field: str) -> dict:
    if value is None:
        return {}
    if not isinstance(value, dict):
        raise SiteConfigError(f"{field} is invalid.")
    return value


# --- sections ---------------------------------------------------------------------------------

_ICONS = ("shield", "star", "heart", "globe", "clock", "phone", "map", "plane", "bed", "sparkles", "users", "badge", "headset", "wallet")

# kind: ("text", max) ("long", max) ("rich",) ("url",) ("image",) ("enum", options) ("int", lo, hi) ("bool",)
_ITEM_SPECS: dict[str, dict] = {
    "destinations": {"name": ("text", 80), "tagline": ("text", 140), "image": ("image",), "url": ("url",)},
    "offers": {"title": ("text", 100), "text": ("text", 240), "badge": ("text", 30), "image": ("image",), "cta_label": ("text", 40), "cta_url": ("url",), "valid_note": ("text", 80)},
    "categories": {"title": ("text", 80), "text": ("text", 200), "image": ("image",), "url": ("url",)},
    "why_us": {"icon": ("enum", _ICONS), "title": ("text", 80), "text": ("text", 240)},
    "services": {"icon": ("enum", _ICONS), "title": ("text", 80), "text": ("text", 240), "url": ("url",)},
    "testimonials": {"quote": ("long", 500), "name": ("text", 80), "role": ("text", 80), "image": ("image",)},
    "trust": {"value": ("text", 30), "label": ("text", 80)},
    "faq": {"question": ("text", 200), "answer": ("long", 1200)},
    "gallery": {"image": ("image",), "alt": ("text", 140), "caption": ("text", 140)},
    "partners": {"name": ("text", 80), "logo": ("image",), "url": ("url",)},
    "inspiration": {"title": ("text", 120), "text": ("text", 240), "image": ("image",), "url": ("url",)},
}
_ITEM_LIMITS = {"destinations": 12, "offers": 8, "categories": 10, "why_us": 8, "services": 8, "testimonials": 8, "trust": 6, "faq": 20, "gallery": 12, "partners": 12, "inspiration": 9}

_COMMON = {"eyebrow": ("text", 60), "title": ("text", 140), "subtitle": ("text", 260), "background": ("enum", ("default", "tinted", "dark", "brand", "image")), "align": ("enum", ("left", "center")), "background_image": ("image",)}
_SECTION_FIELDS: dict[str, dict] = {
    "hero": {**_COMMON, "variant": ("enum", ("image", "split", "search", "centered")), "image": ("image",), "primary_label": ("text", 40), "primary_url": ("url",), "secondary_label": ("text", 40), "secondary_url": ("url",), "overlay": ("int", 0, 80)},
    "intro": {**_COMMON, "body": ("rich",), "image": ("image",)},
    "destinations": {**_COMMON, "variant": ("enum", ("cards", "tiles", "list")), "theme": ("enum", ("any", "popular", "luxury", "adventure", "family", "honeymoon", "group", "business"))},
    "packages": {**_COMMON, "count": ("int", 1, 12), "button_label": ("text", 40)},
    "offers": {**_COMMON, "variant": ("enum", ("cards", "banner"))},
    "categories": {**_COMMON, "variant": ("enum", ("cards", "tiles"))},
    "why_us": {**_COMMON}, "services": {**_COMMON}, "testimonials": {**_COMMON}, "trust": {**_COMMON}, "faq": {**_COMMON},
    "rich_text": {**_COMMON, "body": ("rich",)},
    "gallery": {**_COMMON}, "partners": {**_COMMON}, "inspiration": {**_COMMON},
    "video": {**_COMMON, "provider": ("enum", ("youtube", "vimeo")), "video_id": ("text", 40), "caption": ("text", 200)},
    "contact_cta": {**_COMMON, "body": ("long", 400), "button_label": ("text", 40), "button_url": ("url",)},
    "whatsapp_cta": {**_COMMON, "body": ("long", 400), "button_label": ("text", 40), "message": ("text", 200)},
    "final_cta": {**_COMMON, "body": ("long", 400), "primary_label": ("text", 40), "primary_url": ("url",), "secondary_label": ("text", 40), "secondary_url": ("url",)},
}
_VIDEO_ID_RE = re.compile(r"^[A-Za-z0-9_-]{5,40}$")
_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,40}$")


def _apply_kind(kind: tuple, value: Any, field: str):
    name = kind[0]
    if name == "text":
        return clean_text(value, field, max_len=kind[1])
    if name == "long":
        return clean_text(value, field, max_len=kind[1], multiline=True)
    if name == "rich":
        return clean_richtext(value, field)
    if name == "url":
        return clean_url(value, field)
    if name == "image":
        return clean_image(value, field)
    if name == "enum":
        return _choice(value, field, kind[1], kind[1][0])
    if name == "int":
        return int(_number(value, field, kind[1], kind[2], kind[1]))
    if name == "bool":
        return _bool(value)
    raise AssertionError(kind)


def _spec_json(spec: dict) -> list[dict]:
    out = []
    for key, kind in spec.items():
        f = {"key": key, "kind": kind[0]}
        if kind[0] in ("text", "long"):
            f["max"] = kind[1]
        elif kind[0] == "enum":
            f["options"] = list(kind[1])
        elif kind[0] == "int":
            f["min"], f["max"] = kind[1], kind[2]
        out.append(f)
    return out


def section_schema() -> dict:
    """What the editor needs to draw a form for each section type (so the editor and the validator cannot drift)."""
    return {t: {"fields": _spec_json(_SECTION_FIELDS[t]), "items": _spec_json(_ITEM_SPECS[t]) if t in _ITEM_SPECS else None, "max_items": _ITEM_LIMITS.get(t)} for t in SECTION_TYPES}


def validate_section(raw: Any, *, index: int = 0) -> dict:
    s = _dict(raw, f"Section {index + 1}")
    stype = s.get("type")
    if stype not in SECTION_TYPES:
        raise SiteConfigError(f"Section {index + 1} has an unknown type.")
    sid = s.get("id") or f"{stype}-{index + 1}"
    if not isinstance(sid, str) or not _ID_RE.match(sid):
        raise SiteConfigError(f"Section {index + 1} has an invalid id.")
    props_in = _dict(s.get("props"), f"Section {index + 1}")
    spec = _SECTION_FIELDS[stype]
    label = f"Section {index + 1} ({stype.replace('_', ' ')})"
    unknown = set(props_in) - set(spec) - {"items"}
    if unknown:
        raise SiteConfigError(f"{label} has unsupported settings: {', '.join(sorted(unknown))}.")
    props = {key: _apply_kind(kind, props_in.get(key), f"{label} {key.replace('_', ' ')}") for key, kind in spec.items()}
    if stype == "video":
        if props["video_id"] and not _VIDEO_ID_RE.match(props["video_id"]):
            raise SiteConfigError(f"{label} video id isn't valid.")
    if stype in _ITEM_SPECS:
        items = []
        for n, item in enumerate(_list(props_in.get("items"), f"{label} items", _ITEM_LIMITS[stype])):
            item = _dict(item, f"{label} item {n + 1}")
            unknown = set(item) - set(_ITEM_SPECS[stype])
            if unknown:
                raise SiteConfigError(f"{label} item {n + 1} has unsupported settings: {', '.join(sorted(unknown))}.")
            items.append({k: _apply_kind(kind, item.get(k), f"{label} item {n + 1} {k.replace('_', ' ')}") for k, kind in _ITEM_SPECS[stype].items()})
        props["items"] = items
    elif props_in.get("items"):
        raise SiteConfigError(f"{label} doesn't take a list of items.")
    return {"id": sid, "type": stype, "visible": _bool(s.get("visible"), True), "props": props}


def validate_sections(raw: Any, field: str, max_sections: int) -> list[dict]:
    out, seen = [], set()
    for i, section in enumerate(_list(raw, field, max_sections)):
        clean = validate_section(section, index=i)
        if clean["id"] in seen:
            clean["id"] = f"{clean['id']}-{i + 1}"
        seen.add(clean["id"])
        out.append(clean)
    return out


# --- the document -----------------------------------------------------------------------------

_SOCIALS = ("facebook", "instagram", "x", "linkedin", "youtube", "tiktok", "pinterest")


def _theme(raw: Any, entitlements: dict) -> dict:
    t = _dict(raw, "Theme")
    colors_in = _dict(t.get("colors"), "Theme colours")
    unknown = set(colors_in) - set(COLOR_KEYS)
    if unknown:
        raise SiteConfigError(f"Unknown colour settings: {', '.join(sorted(unknown))}.")
    colors = {k: clean_color(v, f"Colour {k.replace('_', ' ')}") for k, v in colors_in.items() if v}
    heading_font = _choice(t.get("heading_font"), "Heading font", FONTS, DEFAULT_HEADING_FONT)
    body_font = _choice(t.get("body_font"), "Body font", FONTS, DEFAULT_BODY_FONT)
    if not entitlements.get("custom_fonts", True) and (heading_font, body_font) != (DEFAULT_HEADING_FONT, DEFAULT_BODY_FONT):
        raise SiteConfigError("Custom fonts aren't included in your plan.")
    return {
        "preset": _choice(t.get("preset"), "Preset", tuple(PRESETS) + ("custom",), "custom"),
        "colors": colors,
        "heading_font": heading_font, "body_font": body_font,
        "heading_weight": int(_choice(t.get("heading_weight"), "Heading weight", (400, 500, 600, 700, 800), 600)),
        "body_weight": int(_choice(t.get("body_weight"), "Body weight", (300, 400, 500), 400)),
        "heading_scale": _number(t.get("heading_scale"), "Heading scale", 0.85, 1.3, 1.0),
        "body_scale": _number(t.get("body_scale"), "Body scale", 0.9, 1.15, 1.0),
        "line_height": _number(t.get("line_height"), "Line height", 1.3, 1.9, 1.6),
        "letter_spacing": _number(t.get("letter_spacing"), "Letter spacing", -0.02, 0.08, 0.0),
        "heading_transform": _choice(t.get("heading_transform"), "Heading transform", ("none", "uppercase", "capitalize"), "none"),
        "radius": int(_number(t.get("radius"), "Corner radius", 0, 28, 12)),
        "spacing": _choice(t.get("spacing"), "Section spacing", ("compact", "comfortable", "spacious"), "comfortable"),
        "content_width": int(_number(t.get("content_width"), "Content width", 1080, 1440, 1280)),
        "card_style": _choice(t.get("card_style"), "Card style", ("flat", "outlined", "elevated"), "outlined"),
        "button_style": _choice(t.get("button_style"), "Button style", ("solid", "outline", "pill"), "solid"),
        "shadow": _choice(t.get("shadow"), "Shadow", ("none", "soft", "strong"), "soft"),
        "header_height": int(_number(t.get("header_height"), "Header height", 56, 96, 64)),
        "grid_density": _choice(t.get("grid_density"), "Grid density", ("cozy", "comfortable", "airy"), "comfortable"),
    }


def _link(raw: Any, field: str) -> dict:
    d = _dict(raw, field)
    label = clean_text(d.get("label"), f"{field} label", max_len=60, required=True)
    return {"label": label, "url": clean_url(d.get("url"), f"{field} link", allow_empty=False), "visible": _bool(d.get("visible"), True), "new_tab": _bool(d.get("new_tab"), False)}


def _nav(raw: Any) -> list[dict]:
    out = []
    for i, item in enumerate(_list(raw, "Navigation", 10)):
        d = _dict(item, f"Navigation item {i + 1}")
        kind = _choice(d.get("kind"), "Navigation type", ("builtin", "page", "external", "custom"), "custom")
        label = clean_text(d.get("label"), f"Navigation item {i + 1} label", max_len=40, required=True)
        target = d.get("target")
        if kind == "builtin":
            if target not in BUILTIN_NAV:
                raise SiteConfigError(f"Navigation item {i + 1} points at an unknown built-in page.")
        elif kind == "page":
            if not isinstance(target, str) or not _SLUG_RE.match(target):
                raise SiteConfigError(f"Navigation item {i + 1} points at an invalid page.")
        else:
            target = clean_url(target, f"Navigation item {i + 1} link", allow_empty=False)
        children = [_link(c, f"Navigation item {i + 1} submenu") for c in _list(d.get("children"), f"Navigation item {i + 1} submenu", 8)]
        out.append({"id": clean_text(d.get("id") or f"nav-{i + 1}", "Navigation id", max_len=40), "label": label, "kind": kind, "target": target,
                    "visible": _bool(d.get("visible"), True), "new_tab": _bool(d.get("new_tab"), kind == "external"), "children": children})
    return out


def _page_content(raw: Any) -> dict:
    out = {}
    for key, value in _dict(raw, "Page content").items():
        if key not in BUILTIN_PAGES:
            raise SiteConfigError(f"Unknown page: {key}.")
        d = _dict(value, f"{key} page content")
        out[key] = {
            "browser_title": clean_text(d.get("browser_title"), f"{key} browser title", max_len=70),
            "heading": clean_text(d.get("heading"), f"{key} heading", max_len=120),
            "subtitle": clean_text(d.get("subtitle"), f"{key} subtitle", max_len=240),
            "intro": clean_richtext(d.get("intro"), f"{key} introduction", max_len=1500),
            "cta_label": clean_text(d.get("cta_label"), f"{key} button label", max_len=40),
            "cta_url": clean_url(d.get("cta_url"), f"{key} button link"),
            "seo_title": clean_text(d.get("seo_title"), f"{key} SEO title", max_len=70),
            "seo_description": clean_text(d.get("seo_description"), f"{key} SEO description", max_len=170),
        }
    return out


def validate_config(raw: Any, *, entitlements: dict | None = None) -> dict:
    """Returns the cleaned, complete document or raises SiteConfigError with a message fit for the agency."""
    ent = entitlements or {}
    c = _dict(raw, "Configuration")
    ident = _dict(c.get("identity"), "Identity")
    socials_in = _dict(ident.get("socials"), "Social links")
    unknown = set(socials_in) - set(_SOCIALS)
    if unknown:
        raise SiteConfigError(f"Unknown social network: {', '.join(sorted(unknown))}.")
    identity = {
        "display_name": clean_text(ident.get("display_name"), "Website name", max_len=80),
        "short_name": clean_text(ident.get("short_name"), "Short name", max_len=30),
        "tagline": clean_text(ident.get("tagline"), "Tagline", max_len=120),
        "slogan": clean_text(ident.get("slogan"), "Slogan", max_len=120),
        "intro": clean_text(ident.get("intro"), "Introduction", max_len=400, multiline=True),
        "about": clean_richtext(ident.get("about"), "About us", max_len=4000),
        "story": clean_richtext(ident.get("story"), "Brand story", max_len=4000),
        "mission": clean_text(ident.get("mission"), "Mission", max_len=400, multiline=True),
        "category": clean_text(ident.get("category"), "Business category", max_len=60),
        "specializations": [clean_text(s, "Specialisation", max_len=40) for s in _list(ident.get("specializations"), "Specialisations", 12)],
        "target_customers": clean_text(ident.get("target_customers"), "Target customers", max_len=120),
        "markets": [clean_text(s, "Market", max_len=40) for s in _list(ident.get("markets"), "Markets", 20)],
        "location": clean_text(ident.get("location"), "Location", max_len=160),
        "phone": clean_text(ident.get("phone"), "Phone", max_len=30),
        "email": clean_text(ident.get("email"), "Email", max_len=120),
        "hours": clean_text(ident.get("hours"), "Business hours", max_len=160),
        # the agency's own statement; the platform does not verify licences
        "license_note": clean_text(ident.get("license_note"), "Registration / licence note", max_len=200),
        "socials": {k: clean_url(v, f"{k} link", allow_relative=False) for k, v in socials_in.items() if v},
    }
    if identity["email"] and not re.match(r"^[^\s@]+@[^\s@]+\.[^\s@]+$", identity["email"]):
        raise SiteConfigError("Email isn't a valid address.")
    assets_in = _dict(c.get("assets"), "Assets")
    assets = {k: clean_image(assets_in.get(k), k.replace("_", " ")) for k in ("logo_primary", "logo_alt", "logo_dark", "logo_light", "logo_icon", "favicon", "social_image", "hero_image")}
    assets["logo_variant"] = _choice(assets_in.get("logo_variant"), "Logo variant", ("primary", "alt", "light", "dark", "icon"), "primary")
    assets["logo_width"] = int(_number(assets_in.get("logo_width"), "Logo width", 60, 320, 140))
    assets["logo_background"] = _choice(assets_in.get("logo_background"), "Logo background", ("none", "light", "dark", "brand"), "none")
    assets["partner_logos"] = [{"name": clean_text(p.get("name"), "Partner name", max_len=80), "logo": clean_image(p.get("logo"), "Partner logo"), "url": clean_url(p.get("url"), "Partner link")}
                               for p in (_dict(x, "Partner") for x in _list(assets_in.get("partner_logos"), "Partner logos", 12))]
    h = _dict(c.get("header"), "Header")
    ann = _dict(h.get("announcement"), "Announcement bar")
    cta = _dict(h.get("cta"), "Header button")
    header = {
        "layout": _choice(h.get("layout"), "Header layout", ("left", "centered", "split"), "left"),
        "sticky": _bool(h.get("sticky"), True),
        "background": clean_color(h["background"], "Header background") if h.get("background") else "",
        "text": clean_color(h["text"], "Header text") if h.get("text") else "",
        "nav": _nav(h.get("nav")),
        "cta": {"visible": _bool(cta.get("visible"), False), "label": clean_text(cta.get("label"), "Header button label", max_len=30), "url": clean_url(cta.get("url"), "Header button link")},
        "announcement": {"enabled": _bool(ann.get("enabled"), False), "text": clean_text(ann.get("text"), "Announcement text", max_len=160), "url": clean_url(ann.get("url"), "Announcement link"),
                         "background": clean_color(ann["background"], "Announcement background") if ann.get("background") else "", "text_color": clean_color(ann["text_color"], "Announcement text colour") if ann.get("text_color") else ""},
        "show_phone": _bool(h.get("show_phone"), False), "show_whatsapp": _bool(h.get("show_whatsapp"), False),
    }
    if header["cta"]["visible"] and not (header["cta"]["label"] and header["cta"]["url"]):
        raise SiteConfigError("The header button needs a label and a link, or switch it off.")
    f = _dict(c.get("footer"), "Footer")
    footer = {
        "layout": _choice(f.get("layout"), "Footer layout", ("columns", "centered", "minimal"), "columns"),
        "intro": clean_text(f.get("intro"), "Footer introduction", max_len=300, multiline=True),
        "copyright": clean_text(f.get("copyright"), "Copyright line", max_len=160),
        "columns": [{"title": clean_text(col.get("title"), "Footer column title", max_len=40, required=True),
                     "links": [_link(link, f"Footer link in '{col.get('title')}'") for link in _list(col.get("links"), "Footer links", 10)]}
                    for col in (_dict(x, "Footer column") for x in _list(f.get("columns"), "Footer columns", 5))],
        "show_contact": _bool(f.get("show_contact"), True), "show_hours": _bool(f.get("show_hours"), False),
        "show_address": _bool(f.get("show_address"), False), "show_socials": _bool(f.get("show_socials"), True),
        "background": clean_color(f["background"], "Footer background") if f.get("background") else "",
        "text": clean_color(f["text"], "Footer text") if f.get("text") else "",
    }
    home_in = _dict(c.get("home"), "Homepage")
    home = {"enabled": _bool(home_in.get("enabled"), False), "sections": validate_sections(home_in.get("sections"), "Homepage sections", 24)}
    seo_in = _dict(c.get("seo"), "SEO")
    seo = {"default_title": clean_text(seo_in.get("default_title"), "Default SEO title", max_len=70), "default_description": clean_text(seo_in.get("default_description"), "Default SEO description", max_len=170),
           "og_title": clean_text(seo_in.get("og_title"), "Social title", max_len=70), "og_description": clean_text(seo_in.get("og_description"), "Social description", max_len=170),
           "noindex": _bool(seo_in.get("noindex"), False)}
    pol = _dict(c.get("policies"), "Policies")
    policies = {k: clean_richtext(pol.get(k), label, max_len=6000) for k, label in (("cancellation", "Cancellation and refund policy"), ("booking_conditions", "Booking conditions"), ("terms_addendum", "Additional terms"), ("privacy_notice", "Privacy notice"))}
    policies["privacy_contact"] = clean_text(pol.get("privacy_contact"), "Privacy contact", max_len=200)
    banned = {"legal", "required_notices", "platform_terms", "platform_privacy"} & set(c)
    if banned:
        raise SiteConfigError("Platform legal documents and notices can't be edited here.")
    return {
        "schema_version": SCHEMA_VERSION, "identity": identity, "assets": assets, "theme": _theme(c.get("theme"), ent),
        "header": header, "footer": footer, "home": home, "pages": _page_content(c.get("pages")), "seo": seo, "policies": policies,
    }


def validate_custom_page(raw: Any) -> dict:
    d = _dict(raw, "Page")
    return {
        "title": clean_text(d.get("title"), "Page title", max_len=120, required=True),
        "browser_title": clean_text(d.get("browser_title"), "Browser title", max_len=70),
        "seo_description": clean_text(d.get("seo_description"), "SEO description", max_len=170),
        "og_image": clean_image(d.get("og_image"), "Social image"),
        "show_in_nav": _bool(d.get("show_in_nav"), False), "show_in_footer": _bool(d.get("show_in_footer"), False),
        "noindex": _bool(d.get("noindex"), False),
        "sections": validate_sections(d.get("sections"), "Page sections", 24),
    }


def validate_slug(slug: Any) -> str:
    if not isinstance(slug, str) or not _SLUG_RE.match(slug.strip().lower()) or len(slug) > 60:
        raise SiteConfigError("The page address can only use lowercase letters, numbers and hyphens (up to 60 characters).")
    slug = slug.strip().lower()
    if slug in RESERVED_SLUGS:
        raise SiteConfigError(f"'{slug}' is a reserved address used by the platform. Choose another.")
    return slug


# --- defaults, presets, warnings ---------------------------------------------------------------

def default_config(agency: dict) -> dict:
    """What an agency that has never opened the Brand Studio looks like: its existing name, colour and logo, the
    standard navigation, and the AI planner as the home page (the homepage builder is opt-in)."""
    colors = {"primary": (agency.get("brand_color") or "#d6136c").lower(), "button_background": (agency.get("brand_color") or "#d6136c").lower()}
    return {
        "schema_version": SCHEMA_VERSION,
        "identity": {"display_name": agency.get("name") or "", "short_name": "", "tagline": "", "slogan": "", "intro": "", "about": "", "story": "", "mission": "", "category": "", "specializations": [], "target_customers": "", "markets": [], "location": "", "phone": agency.get("contact_phone") or "", "email": agency.get("contact_email") or "", "hours": "", "license_note": "", "socials": {}},
        "assets": {"logo_primary": agency.get("logo_url") or "", "logo_alt": "", "logo_dark": "", "logo_light": "", "logo_icon": "", "favicon": "", "social_image": "", "hero_image": "", "logo_variant": "primary", "logo_width": 140, "logo_background": "none", "partner_logos": []},
        "theme": {"preset": "custom", "colors": colors, "heading_font": DEFAULT_HEADING_FONT, "body_font": DEFAULT_BODY_FONT, "heading_weight": 600, "body_weight": 400, "heading_scale": 1.0, "body_scale": 1.0, "line_height": 1.6, "letter_spacing": 0.0, "heading_transform": "none", "radius": 12, "spacing": "comfortable", "content_width": 1280, "card_style": "outlined", "button_style": "solid", "shadow": "soft", "header_height": 64, "grid_density": "comfortable"},
        "header": {"layout": "left", "sticky": True, "background": "", "text": "", "nav": [{"id": f"nav-{k}", "label": v[1], "kind": "builtin", "target": k, "visible": True, "new_tab": False, "children": []} for k, v in BUILTIN_NAV.items()], "cta": {"visible": False, "label": "", "url": ""}, "announcement": {"enabled": False, "text": "", "url": "", "background": "", "text_color": ""}, "show_phone": False, "show_whatsapp": False},
        "footer": {"layout": "columns", "intro": "", "copyright": "", "columns": [], "show_contact": True, "show_hours": False, "show_address": False, "show_socials": True, "background": "", "text": ""},
        "home": {"enabled": False, "sections": []},
        "pages": {}, "seo": {"default_title": "", "default_description": "", "og_title": "", "og_description": "", "noindex": False},
        "policies": {"cancellation": "", "booking_conditions": "", "terms_addendum": "", "privacy_notice": "", "privacy_contact": ""},
    }


def apply_preset(config: dict, preset: str) -> dict:
    if preset not in PRESETS:
        raise SiteConfigError("Unknown preset.")
    out = {**config, "theme": {**config.get("theme", {}), **{k: v for k, v in PRESETS[preset]["theme"].items() if k != "colors"}, "colors": dict(PRESETS[preset]["theme"]["colors"]), "preset": preset}}
    return out


def starter_home_sections() -> list[dict]:
    """A sensible, fully editable homepage to start from: hero, why-us, packages, FAQ and a closing call to action."""
    return validate_sections([
        {"id": "hero-1", "type": "hero", "props": {"variant": "centered", "title": "Plan your next trip with us", "subtitle": "Search flights and hotels, or let our AI planner build your itinerary.", "primary_label": "Plan with AI", "primary_url": "/plan", "secondary_label": "Search flights", "secondary_url": "/flights", "overlay": 40}},
        {"id": "why-1", "type": "why_us", "props": {"title": "Why travel with us"}},
        {"id": "packages-1", "type": "packages", "props": {"title": "Featured packages", "count": 6, "button_label": "View all packages"}},
        {"id": "faq-1", "type": "faq", "props": {"title": "Frequently asked questions"}},
        {"id": "cta-1", "type": "final_cta", "props": {"title": "Ready when you are", "primary_label": "Plan with AI", "primary_url": "/plan", "secondary_label": "Contact us", "secondary_url": "/pages/contact"}},
    ], "Starter sections", 24)


def _luminance(hex_color: str) -> float:
    r, g, b = (int(hex_color[i:i + 2], 16) / 255 for i in (1, 3, 5))
    lin = lambda v: v / 12.92 if v <= 0.03928 else ((v + 0.055) / 1.055) ** 2.4
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)


def contrast_ratio(fg: str, bg: str) -> float:
    a, b = sorted((_luminance(fg), _luminance(bg)), reverse=True)
    return (a + 0.05) / (b + 0.05)


_PAIR_DEFAULTS = {"text": "#374151", "heading": "#111827", "background": "#ffffff", "button_background": "#d6136c", "button_text": "#ffffff",
                  "header_background": "#ffffff", "header_text": "#111827", "footer_background": "#111827", "footer_text": "#e5e7eb", "link": "#d6136c",
                  "card_background": "#ffffff", "primary": "#d6136c"}


def contrast_warnings(config: dict) -> list[dict]:
    """Non-blocking readability warnings (WCAG AA, 4.5:1 for text)."""
    colors = {**_PAIR_DEFAULTS, **(config.get("theme", {}).get("colors") or {})}
    header, footer = config.get("header", {}), config.get("footer", {})
    colors["header_background"] = header.get("background") or colors["header_background"]
    colors["header_text"] = header.get("text") or colors["header_text"]
    colors["footer_background"] = footer.get("background") or colors["footer_background"]
    colors["footer_text"] = footer.get("text") or colors["footer_text"]
    pairs = (("Body text", "text", "background"), ("Headings", "heading", "background"), ("Text on cards", "text", "card_background"),
             ("Button text", "button_text", "button_background"), ("Header text", "header_text", "header_background"),
             ("Footer text", "footer_text", "footer_background"), ("Links", "link", "background"))
    out = []
    for label, fg, bg in pairs:
        ratio = contrast_ratio(colors[fg], colors[bg])
        if ratio < 4.5:
            out.append({"area": label, "ratio": round(ratio, 2), "message": f"{label} is hard to read ({ratio:.1f}:1; aim for 4.5:1 or more)."})
    return out


# --- entitlements -------------------------------------------------------------------------------

ENTITLEMENT_KEYS = ("brand_studio", "custom_pages", "advanced_sections", "custom_fonts", "custom_domain", "advanced_seo")


def site_entitlements(agency: dict) -> dict:
    """What an agency may use in the Brand Studio. Today driven by the existing super-admin switches
    (agency.enabled_features); a missing key means allowed, so nothing an agency already has is taken away. A
    plan-based source can replace this one function without touching the callers."""
    features = agency.get("enabled_features") or {}
    return {k: bool(features.get(k, True)) for k in ENTITLEMENT_KEYS}


def now_utc() -> datetime:
    return datetime.now(timezone.utc)
