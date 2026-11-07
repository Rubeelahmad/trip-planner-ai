"""Voice typing on phones: a recorded clip in, text out. Small clips only, audio only, rate-limited, and honest when it cannot work."""
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.config import settings
from app.platform import whatsapp_gateway
from app.platform.routers import public


@pytest.fixture
def api(monkeypatch):
    calls = []

    async def fake_transcribe(*, audio_bytes, mime_type, language=None):
        calls.append((len(audio_bytes), mime_type, language))
        return "plan a trip to rome" if audio_bytes else None

    monkeypatch.setattr(whatsapp_gateway, "transcribe_voice_note", fake_transcribe)
    monkeypatch.setattr(settings, "groq_api_key", "test-key")
    monkeypatch.setattr(public, "_transcribe_limiter", public.SlidingWindowLimiter(max_events=3, window_seconds=600))
    app = FastAPI()
    app.include_router(public.router)
    return TestClient(app), calls


def _post(client, data=b"x" * 2000, ctype="audio/webm", params=None):
    return client.post("/api/public/transcribe", params=params or {}, files={"audio": ("voice.webm", data, ctype)})


def test_a_clip_becomes_text_and_the_language_hint_is_passed(api):
    client, calls = api
    r = _post(client, params={"language": "ar"})
    assert r.status_code == 200 and r.json() == {"text": "plan a trip to rome"}
    assert calls == [(2000, "audio/webm", "ar")]


def test_codecs_in_the_content_type_are_accepted_and_an_unknown_language_is_ignored(api):
    client, calls = api
    assert _post(client, ctype="audio/webm;codecs=opus", params={"language": "fr"}).status_code == 200
    assert calls[0][1] == "audio/webm" and calls[0][2] is None


def test_non_audio_oversize_and_empty_uploads_are_refused(api):
    client, calls = api
    assert _post(client, ctype="application/pdf").status_code == 415
    assert _post(client, data=b"x" * (5 * 1024 * 1024 + 10)).status_code == 413
    assert _post(client, data=b"").status_code == 422
    assert calls == [] or all(c[0] > 0 for c in calls)


def test_without_a_speech_key_it_says_so_plainly(api, monkeypatch):
    client, _ = api
    monkeypatch.setattr(settings, "groq_api_key", "")
    r = _post(client)
    assert r.status_code == 503 and "type your message" in r.json()["detail"]


def test_a_failed_transcription_is_a_friendly_422(api, monkeypatch):
    client, _ = api

    async def nothing(**kw):
        return None

    monkeypatch.setattr(whatsapp_gateway, "transcribe_voice_note", nothing)
    assert _post(client).status_code == 422


def test_it_is_rate_limited_per_visitor(api):
    client, _ = api
    codes = [_post(client).status_code for _ in range(4)]
    assert codes == [200, 200, 200, 429]
