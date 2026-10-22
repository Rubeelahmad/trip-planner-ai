"""A durable record of every WhatsApp message the platform sends.

The agency dashboard's WhatsApp window used to be built from the AI's *transcript* (the `messages` table). Anything the
bot sent that was not an AI turn (menus, trip-style lists, the itinerary PDF, "payment received", feedback requests,
nudges, hand-off notices, template messages) reached the customer but never the dashboard. Now every successful send
through the gateway records what was actually delivered to Meta (text, kind, wamid, conversation) in `whatsapp_outbound`,
and the window is built from that (see repo.list_whatsapp_timeline). Recording is best-effort: it can never stop or
repeat a customer message.
"""
import logging
from typing import Any

from app.platform import repo

logger = logging.getLogger("trip_planner.platform.wa_outbox")


def describe_send(kind: str, kw: dict[str, Any]) -> str:
    """What the customer saw, as plain text for the dashboard."""
    if kind == "text":
        return str(kw.get("text") or "")
    if kind == "buttons":
        titles = " | ".join(str(b[1]) for b in kw.get("buttons") or [])
        return f"{kw.get('body_text') or ''}\n[{titles}]".strip()
    if kind == "list":
        rows = kw.get("rows") or []
        titles = "\n".join(f"• {r[1]}" for r in rows[:10])
        return f"{kw.get('body_text') or ''}\n[{kw.get('button_label') or 'Options'}]\n{titles}".strip()
    if kind == "document":
        caption = kw.get("caption")
        return f"📎 {kw.get('filename') or 'document'}" + (f"\n{caption}" if caption else "")
    if kind == "template":
        return f"Template message: {kw.get('template_name') or ''}".strip()
    return ""


async def record_sent(kind: str, wamid: str | None, kw: dict[str, Any]) -> None:
    """Called by the gateway after Meta accepted a send. `wamid` is Meta's message id (the key; a send without one
    cannot be matched to delivery receipts and is skipped)."""
    if not wamid:
        return
    try:
        phone_number_id, to = str(kw.get("phone_number_id")), str(kw.get("to"))
        channel = await repo.get_whatsapp_channel_by_phone_number_id(phone_number_id)
        conversation = await repo.get_whatsapp_conversation(channel["agency_id"], to) if channel else None
        await repo.record_whatsapp_outbound_message(
            wamid, phone_number_id, to, agency_id=channel["agency_id"] if channel else None,
            thread_id=conversation["thread_id"] if conversation else None, kind=kind, body=describe_send(kind, kw),
        )
        if channel:
            from app.platform import ws_manager

            await ws_manager.manager.broadcast(channel["agency_id"], {"type": "whatsapp_message", "wa_id": to, "phase": "sent"})
    except Exception:  # noqa: BLE001 — never let bookkeeping affect a customer message
        logger.warning("could not record an outbound WhatsApp message", exc_info=True)
