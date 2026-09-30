"""Best-effort side-channel alerts for things the platform team should
notice quickly — currently just a new demo request (see
routers/public.py). Failures here are logged, never raised: the demo
request row is already saved by the time this runs, so a broken SMTP or
WhatsApp credential must never turn into a 500 for the agency submitting
the form — the request just doesn't get an extra heads-up, and it's still
sitting in /admin/demo-requests either way."""
import logging
import re

from app.config import settings
from app.platform import email_gateway, whatsapp_gateway

logger = logging.getLogger("trip_planner.platform.notifications")


def _demo_request_body(request: dict) -> str:
    slots = ", ".join(request.get("preferred_slots") or []) or "Not specified"
    lines = [
        f"New demo request from {request['name']}",
        f"Email: {request['email']}",
        f"Phone: {request['phone']}",
    ]
    if request.get("agency_name"):
        lines.append(f"Agency: {request['agency_name']}")
    lines.append(f"Preferred time slots: {slots}")
    if request.get("timezone"):
        lines.append(f"Timezone: {request['timezone']}")
    if request.get("notes"):
        lines.append(f"Notes: {request['notes']}")
    return "\n".join(lines)


async def notify_demo_request(request: dict) -> None:
    body = _demo_request_body(request)

    if settings.smtp_enabled:
        try:
            await email_gateway.send_email(
                settings.resolved_demo_notify_email, f"New demo request — {request['name']}", body,
            )
        except email_gateway.EmailSendError:
            logger.warning("demo request email notification failed", exc_info=True)

    if settings.platform_whatsapp_enabled:
        try:
            wa_to = re.sub(r"\D", "", settings.demo_request_notify_whatsapp)
            await whatsapp_gateway.send_text_message(
                phone_number_id=settings.platform_whatsapp_phone_number_id,
                access_token=settings.platform_whatsapp_access_token,
                to=wa_to,
                text=body,
            )
        except whatsapp_gateway.WhatsAppSendError:
            logger.warning("demo request WhatsApp notification failed", exc_info=True)
