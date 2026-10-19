"""WhatsApp trip-style step: menu rows respect WhatsApp's limits, mirror the
web planner's styles, and the 'has trip details' / 'surprise me' matchers."""
import pytest

from app.platform.routers import whatsapp as wa


def test_style_rows_fit_whatsapp_list_limits():
    assert len(wa._STYLE_ROWS) <= 10
    ids = [r[0] for r in wa._STYLE_ROWS]
    assert len(set(ids)) == len(ids)
    for rid, title, desc in wa._STYLE_ROWS:
        assert len(title) <= 24, title
        assert len(desc) <= 72, desc
        assert rid.startswith("style_")


def test_styles_mirror_web_planner():
    titles = {t for t, _d, _e in wa._STYLES.values()}
    assert titles == {
        "Honeymoon", "Family vacation", "Corporate tour", "Groups & organisations",
        "Solo adventure", "Friends getaway", "Luxury escape", "Adventure & nature",
    }
    assert "style_other" in [r[0] for r in wa._STYLE_ROWS]


@pytest.mark.parametrize("text,expected", [
    ("hi", False), ("hello there", False), ("menu", False), ("ok", False),
    ("Plan a 5 day trip to Rome for two", True), ("flights Dubai to London next friday", True),
])
def test_has_trip_details(text, expected):
    assert wa._has_trip_details(text) is expected


@pytest.mark.parametrize("text", ["surprise me", "Surprise", "you choose", "suggest something", "any!"])
def test_surprise_matcher(text):
    assert wa._SURPRISE_RE.match(text)


def test_surprise_matcher_ignores_real_answers():
    assert not wa._SURPRISE_RE.match("Dubai in March for 4 people")
