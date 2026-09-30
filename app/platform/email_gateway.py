"""Outbound email via plain SMTP — no third-party email API/account
needed, unlike whatsapp_gateway.py's Meta Cloud API. smtplib is stdlib
and blocking, so sends run in a thread (asyncio.to_thread) rather than
stalling the event loop, the same reason httpx.AsyncClient is used for
WhatsApp's HTTP calls. Currently only used to notify the platform team of
a new demo request (see routers/public.py); settings.smtp_enabled gates
whether this is even attempted."""
import asyncio
import logging
import smtplib
from email.mime.text import MIMEText

from app.config import settings

logger = logging.getLogger("trip_planner.platform.email")


class EmailSendError(Exception):
    """Wraps any SMTP failure so callers don't need to know smtplib's
    several distinct exception types."""


def _send_sync(to_email: str, subject: str, body: str) -> None:
    msg = MIMEText(body)
    msg["Subject"] = subject
    msg["From"] = settings.smtp_from_email
    msg["To"] = to_email
    with smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=10) as server:
        server.starttls()
        if settings.smtp_username:
            server.login(settings.smtp_username, settings.smtp_password)
        server.sendmail(settings.smtp_from_email, [to_email], msg.as_string())


async def send_email(to_email: str, subject: str, body: str) -> None:
    try:
        await asyncio.to_thread(_send_sync, to_email, subject, body)
    except Exception as e:  # noqa: BLE001 — smtplib raises many distinct exception types
        logger.error("Email send failed: %s", e)
        raise EmailSendError(str(e)) from e
