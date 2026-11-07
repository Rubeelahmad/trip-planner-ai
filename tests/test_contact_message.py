"""The Contact Us form: saved first, e-mailed second, abuse-resistant."""
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.platform import notifications, repo
from app.platform.routers import public
from app.platform.schemas import ContactMessageCreate

GOOD = {"name": "Sara Khan", "email": "sara@agency.test", "message": "We run a small agency and want a demo."}


@pytest.fixture
def api(monkeypatch):
    saved, statuses = [], {}

    async def create_contact_message(**kw):
        row = {"id": len(saved) + 1, **kw}
        saved.append(row)
        return row

    async def set_status(message_id, status):
        statuses[message_id] = status

    async def notify(message):
        return "sent"

    monkeypatch.setattr(repo, "create_contact_message", create_contact_message)
    monkeypatch.setattr(repo, "set_contact_message_email_status", set_status)
    monkeypatch.setattr(notifications, "notify_contact_message", notify)
    monkeypatch.setattr(public, "_contact_limiter", public.SlidingWindowLimiter(max_events=5, window_seconds=3600))
    app = FastAPI()
    app.include_router(public.router)
    return TestClient(app), saved, statuses


def test_a_valid_message_is_saved_then_marked_sent(api):
    client, saved, statuses = api
    r = client.post("/api/public/contact", json=GOOD)
    assert r.status_code == 201 and r.json() == {"ok": True}
    assert saved[0]["email"] == "sara@agency.test"
    assert statuses == {1: "sent"}


def test_a_mail_failure_keeps_the_message(api, monkeypatch):
    client, saved, statuses = api

    async def boom(message):
        raise RuntimeError("smtp down")

    monkeypatch.setattr(notifications, "notify_contact_message", boom)
    assert client.post("/api/public/contact", json=GOOD).status_code == 201
    assert len(saved) == 1 and statuses == {1: "failed"}


def test_bots_that_fill_the_honeypot_store_nothing(api):
    client, saved, _ = api
    r = client.post("/api/public/contact", json={**GOOD, "website": "http://spam.test"})
    assert r.status_code == 201 and saved == []


def test_bad_input_is_refused(api):
    client, saved, _ = api
    assert client.post("/api/public/contact", json={**GOOD, "email": "nope"}).status_code == 422
    assert client.post("/api/public/contact", json={**GOOD, "message": "short"}).status_code == 422
    assert client.post("/api/public/contact", json={**GOOD, "interest": "free money"}).status_code == 422
    assert client.post("/api/public/contact", json={**GOOD, "business_type": "pirate"}).status_code == 422
    assert saved == []


def test_the_sixth_message_in_an_hour_is_limited(api):
    client, saved, _ = api
    codes = [client.post("/api/public/contact", json=GOOD).status_code for _ in range(6)]
    assert codes == [201] * 5 + [429]


def test_offered_choices_are_accepted():
    m = ContactMessageCreate(**GOOD, business_type="travel_agency", interest="complete_platform")
    assert m.interest == "complete_platform"
