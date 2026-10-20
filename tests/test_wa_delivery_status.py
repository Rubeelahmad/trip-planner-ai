"""Delivery receipts from Meta's webhook: parsing and the signature check."""
import json

from app.config import settings
from app.platform import whatsapp_gateway as gw
from app.platform.routers import whatsapp as wa

PAYLOAD = {"entry": [{"changes": [{"field": "messages", "value": {
    "metadata": {"phone_number_id": "PN1"},
    "statuses": [
        {"id": "wamid.A", "status": "delivered", "recipient_id": "971500000000"},
        {"id": "wamid.B", "status": "failed", "errors": [{"title": "Re-engagement message", "code": 131047}]},
        {"id": "wamid.C"},                                  # malformed: no status
    ],
}}]}]}


def test_statuses_are_parsed_and_malformed_ones_skipped():
    out = gw.parse_status_updates(PAYLOAD)
    assert [(u["wamid"], u["status"], u["error"]) for u in out] == [("wamid.A", "delivered", None), ("wamid.B", "failed", "Re-engagement message")]
    assert out[0]["phone_number_id"] == "PN1"


def test_a_status_payload_is_not_mistaken_for_a_customer_message():
    assert gw.parse_inbound_messages(PAYLOAD) == []


async def test_a_receipt_with_a_bad_signature_is_ignored(monkeypatch):
    saved = []

    async def channel(_pn): return {"agency_id": 5, "app_secret_encrypted": "enc"}
    async def record(*a, **k): saved.append(a)

    monkeypatch.setattr(wa.repo, "get_whatsapp_channel_by_phone_number_id", channel)
    monkeypatch.setattr(wa.repo, "record_whatsapp_message_status", record)
    monkeypatch.setattr(wa.crypto, "decrypt_secret", lambda _v: "secret")
    update = gw.parse_status_updates(PAYLOAD)[0]
    await wa._record_delivery_status(update, json.dumps(PAYLOAD).encode(), "sha256=wrong")
    assert saved == []


async def test_a_valid_receipt_is_stored_for_the_right_agency(monkeypatch):
    import hashlib
    import hmac

    saved, pushed = [], []
    body = json.dumps(PAYLOAD).encode()
    sig = "sha256=" + hmac.new(b"secret", body, hashlib.sha256).hexdigest()

    async def channel(_pn): return {"agency_id": 5, "app_secret_encrypted": "enc"}
    async def record(agency_id, wamid, status, error=None): saved.append((agency_id, wamid, status, error))
    async def broadcast(agency_id, event): pushed.append((agency_id, event["phase"]))

    monkeypatch.setattr(wa.repo, "get_whatsapp_channel_by_phone_number_id", channel)
    monkeypatch.setattr(wa.repo, "record_whatsapp_message_status", record)
    monkeypatch.setattr(wa.crypto, "decrypt_secret", lambda _v: "secret")
    monkeypatch.setattr(wa.ws_manager.manager, "broadcast", broadcast)
    monkeypatch.setattr(settings, "environment", "development")
    await wa._record_delivery_status(gw.parse_status_updates(PAYLOAD)[1], body, sig)
    assert saved == [(5, "wamid.B", "failed", "Re-engagement message")] and pushed == [(5, "status")]
