"""Brand Studio validation: everything an agency can store is typed, bounded and safe. Offline."""
import pytest

from app.platform import site_config as sc


def _base():
    return sc.default_config({"name": "Acme", "brand_color": "#112233", "logo_url": "", "contact_email": "a@b.co", "contact_phone": ""})


def test_defaults_and_every_preset_validate():
    base = _base()
    assert sc.validate_config(base)["identity"]["display_name"] == "Acme"
    for name in sc.PRESETS:
        sc.validate_config(sc.apply_preset(base, name))


def test_starter_home_validates_and_uses_only_known_sections():
    sections = sc.starter_home_sections()
    assert sections and all(s["type"] in sc.SECTION_TYPES for s in sections)


@pytest.mark.parametrize("url", ["javascript:alert(1)", "JaVaScRiPt:alert(1)", "data:text/html,x", "//evil.com", "http://plain.com", "/agency/billing", "/admin", "/api/x", "/login", "ftp://x.com", "https://", "vbscript:x"])
def test_dangerous_or_private_links_are_rejected(url):
    with pytest.raises(sc.SiteConfigError):
        sc.clean_url(url, "link")


@pytest.mark.parametrize("url", ["https://example.com/a?b=1", "/flights", "/pages/about", "mailto:hi@example.com", "tel:+971501234567", "#faq"])
def test_normal_links_are_accepted(url):
    assert sc.clean_url(url, "link") == url


def test_markup_is_stripped_and_unsafe_markdown_links_rejected():
    assert "<" not in sc.clean_text("<img src=x onerror=alert(1)>Hi <b>there</b>", "t")
    assert sc.clean_richtext("<script>x</script>Hello **w**", "r") == "xHello **w**"
    with pytest.raises(sc.SiteConfigError):
        sc.clean_richtext("[click](javascript:alert(1))", "r")


def test_colors_fonts_and_sizes_are_allow_listed_and_bounded():
    base = _base()
    for mutate in (
        lambda c: c["theme"]["colors"].update(primary="red"),
        lambda c: c["theme"]["colors"].update(primary="url(x)"),
        lambda c: c["theme"]["colors"].update(sparkle="#ffffff"),
        lambda c: c["theme"].update(heading_font="Evil; } body { display:none"),
        lambda c: c["theme"].update(radius=500),
        lambda c: c["theme"].update(content_width=99999),
    ):
        cfg = sc.apply_preset(base, "classic")
        mutate(cfg)
        with pytest.raises(sc.SiteConfigError):
            sc.validate_config(cfg)


def test_sections_reject_unknown_types_props_and_oversize_lists():
    ok = {"type": "faq", "props": {"title": "Q"}}
    for bad in ({"type": "iframe"}, {"type": "hero", "props": {"onclick": "x"}}, {"type": "faq", "props": {"items": [{"question": "q", "answer": "a", "evil": 1}]}},
                {"type": "faq", "props": {"items": [{"question": "q", "answer": "a"}] * 21}}, {"type": "video", "props": {"video_id": "bad id!"}},
                {"type": "hero", "props": {"items": [{"x": 1}]}}):
        with pytest.raises(sc.SiteConfigError):
            sc.validate_sections([bad], "s", 24)
    assert sc.validate_sections([ok], "s", 24)[0]["visible"] is True
    with pytest.raises(sc.SiteConfigError):
        sc.validate_sections([ok] * 25, "s", 24)


def test_reserved_and_malformed_slugs():
    for slug in ("flights", "hotels", "pay", "api", "admin", "agency", "privacy", "legal", "login", "uploads", "_next"):
        with pytest.raises(sc.SiteConfigError):
            sc.validate_slug(slug)
    for slug in ("Bad_Slug", "a b", "-x", "x-", "", "x" * 61, "../etc"):
        with pytest.raises(sc.SiteConfigError):
            sc.validate_slug(slug)
    assert sc.validate_slug("about-us") == "about-us"


def test_platform_legal_content_cannot_be_part_of_the_document():
    for key in ("legal", "required_notices", "platform_terms", "platform_privacy"):
        with pytest.raises(sc.SiteConfigError):
            sc.validate_config({**_base(), key: {"x": 1}})


def test_navigation_items_must_point_somewhere_safe():
    base = _base()
    base["header"]["nav"] = [{"label": "Hi", "kind": "builtin", "target": "nope"}]
    with pytest.raises(sc.SiteConfigError):
        sc.validate_config(base)
    base["header"]["nav"] = [{"label": "Hi", "kind": "page", "target": "../x"}]
    with pytest.raises(sc.SiteConfigError):
        sc.validate_config(base)
    base["header"]["nav"] = [{"label": "x", "kind": "builtin", "target": "flights"}] * 11
    with pytest.raises(sc.SiteConfigError):
        sc.validate_config(base)


def test_contrast_warnings_flag_unreadable_pairs_only():
    cfg = _base()
    cfg["theme"]["colors"].update(button_background="#ffffff", button_text="#fefefe")
    areas = [w["area"] for w in sc.contrast_warnings(cfg)]
    assert "Button text" in areas and "Body text" not in areas
    assert sc.contrast_ratio("#000000", "#ffffff") == pytest.approx(21.0)


def test_entitlements_default_to_allowed_and_can_be_switched_off():
    assert all(sc.site_entitlements({}).values())
    assert sc.site_entitlements({"enabled_features": {"custom_pages": False}})["custom_pages"] is False
    cfg = sc.apply_preset(_base(), "classic")
    cfg["theme"]["heading_font"] = "Lora"
    with pytest.raises(sc.SiteConfigError):
        sc.validate_config(cfg, entitlements={"custom_fonts": False})
