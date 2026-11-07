"""The e-mailed "forgot password" flow: one-time, expiring links; no account enumeration; sessions end on reset."""
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.platform import notifications, repo
from app.platform.routers import auth

USER = {"id": 7, "email": "owner@agency.test", "full_name": "Owner", "is_active": True}


class Store:
    """Stands in for the password_reset_tokens table and the users table."""

    def __init__(self):
        self.tokens: dict[str, dict] = {}
        self.passwords: dict[int, str] = {}
        self.sent: list[str] = []
        self.notified: list[str] = []
        self.cooldown = False  # when True, behaves as if a link was issued seconds ago


@pytest.fixture
def api(monkeypatch):
    store = Store()

    async def get_user_by_email(email):
        return dict(USER) if email == USER["email"] else None

    async def get_user(user_id):
        return dict(USER) if user_id == USER["id"] else None

    async def create_password_reset(user_id, token_hash, expires_at):
        if store.cooldown and any(t["user_id"] == user_id for t in store.tokens.values()):
            return False
        for t in store.tokens.values():
            if t["user_id"] == user_id and t["used"] is None:
                t["used"] = datetime.now(timezone.utc)
        store.tokens[token_hash] = {"user_id": user_id, "expires": expires_at, "used": None}
        return True

    async def consume_password_reset(token_hash):
        t = store.tokens.get(token_hash)
        if not t or t["used"] is not None or t["expires"] <= datetime.now(timezone.utc):
            return None
        t["used"] = datetime.now(timezone.utc)
        return t["user_id"]

    async def set_user_password(user_id, password_hash):
        store.passwords[user_id] = password_hash
        return True

    async def hash_password(pw):
        return f"hashed:{pw}"

    async def send_password_reset(email, name, url, minutes):
        store.sent.append(url)
        return True

    async def notify_password_changed(email, name):
        store.notified.append(email)

    monkeypatch.setattr(repo, "get_user_by_email", get_user_by_email)
    monkeypatch.setattr(repo, "get_user", get_user)
    monkeypatch.setattr(repo, "create_password_reset", create_password_reset)
    monkeypatch.setattr(repo, "consume_password_reset", consume_password_reset)
    monkeypatch.setattr(repo, "set_user_password", set_user_password)
    monkeypatch.setattr(auth, "hash_password", hash_password)
    monkeypatch.setattr(notifications, "send_password_reset", send_password_reset)
    monkeypatch.setattr(notifications, "notify_password_changed", notify_password_changed)

    app = FastAPI()
    app.include_router(auth.router)
    return TestClient(app), store


def _token_from(store: Store) -> str:
    return store.sent[-1].split("token=")[1]


def test_forgot_password_answers_the_same_for_unknown_addresses(api):
    client, store = api
    known = client.post("/api/auth/forgot-password", json={"email": USER["email"]})
    unknown = client.post("/api/auth/forgot-password", json={"email": "nobody@nowhere.test"})
    assert known.status_code == unknown.status_code == 200
    assert known.json() == unknown.json() == {"ok": True}
    assert len(store.sent) == 1  # only the real account got a link


def test_link_sets_the_password_and_works_once(api):
    client, store = api
    client.post("/api/auth/forgot-password", json={"email": USER["email"]})
    token = _token_from(store)
    ok = client.post("/api/auth/reset-password", json={"token": token, "new_password": "Brand-new-pass-9"})
    assert ok.status_code == 200
    assert store.passwords[USER["id"]] == "hashed:Brand-new-pass-9"
    assert store.notified == [USER["email"]]
    again = client.post("/api/auth/reset-password", json={"token": token, "new_password": "Another-pass-77"})
    assert again.status_code == 400


def test_a_newer_link_retires_the_older_one(api):
    client, store = api
    client.post("/api/auth/forgot-password", json={"email": USER["email"]})
    first = _token_from(store)
    client.post("/api/auth/forgot-password", json={"email": USER["email"]})
    second = _token_from(store)
    assert first != second
    assert client.post("/api/auth/reset-password", json={"token": first, "new_password": "Brand-new-pass-9"}).status_code == 400
    assert client.post("/api/auth/reset-password", json={"token": second, "new_password": "Brand-new-pass-9"}).status_code == 200


def test_expired_and_made_up_links_are_refused(api):
    client, store = api
    client.post("/api/auth/forgot-password", json={"email": USER["email"]})
    token = _token_from(store)
    for t in store.tokens.values():
        t["expires"] = datetime.now(timezone.utc) - timedelta(minutes=1)
    assert client.post("/api/auth/reset-password", json={"token": token, "new_password": "Brand-new-pass-9"}).status_code == 400
    assert client.post("/api/auth/reset-password", json={"token": "not-a-real-token", "new_password": "Brand-new-pass-9"}).status_code == 400
    assert store.passwords == {}


def test_weak_new_password_is_refused_and_keeps_the_link(api):
    client, store = api
    client.post("/api/auth/forgot-password", json={"email": USER["email"]})
    token = _token_from(store)
    weak = client.post("/api/auth/reset-password", json={"token": token, "new_password": "short"})
    assert weak.status_code == 422
    assert client.post("/api/auth/reset-password", json={"token": token, "new_password": "Brand-new-pass-9"}).status_code == 200


def test_the_database_holds_only_a_hash_of_the_token(api):
    client, store = api
    client.post("/api/auth/forgot-password", json={"email": USER["email"]})
    token = _token_from(store)
    assert token not in store.tokens
    assert auth._token_hash(token) in store.tokens


def test_requests_inside_the_cooldown_send_nothing_more(api):
    client, store = api
    store.cooldown = True
    for _ in range(3):
        assert client.post("/api/auth/forgot-password", json={"email": USER["email"]}).json() == {"ok": True}
    assert len(store.sent) == 1


def test_a_deactivated_account_gets_no_link(api, monkeypatch):
    client, store = api

    async def inactive(email):
        return {**USER, "is_active": False}

    monkeypatch.setattr(repo, "get_user_by_email", inactive)
    assert client.post("/api/auth/forgot-password", json={"email": USER["email"]}).status_code == 200
    assert store.sent == []


def test_a_link_for_an_account_deactivated_since_is_refused(api, monkeypatch):
    client, store = api
    client.post("/api/auth/forgot-password", json={"email": USER["email"]})
    token = _token_from(store)

    async def inactive(user_id):
        return {**USER, "is_active": False}

    monkeypatch.setattr(repo, "get_user", inactive)
    assert client.post("/api/auth/reset-password", json={"token": token, "new_password": "Brand-new-pass-9"}).status_code == 400
    assert store.passwords == {}


def test_a_send_failure_is_invisible_to_the_requester(api, monkeypatch):
    client, store = api

    async def boom(*a, **k):
        raise RuntimeError("smtp down")

    monkeypatch.setattr(notifications, "send_password_reset", boom)
    assert client.post("/api/auth/forgot-password", json={"email": USER["email"]}).json() == {"ok": True}
