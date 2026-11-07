"""Outbound email via plain SMTP — no third-party email API/account
needed, unlike whatsapp_gateway.py's Meta Cloud API. smtplib is stdlib
and blocking, so sends run in a thread (asyncio.to_thread) rather than
stalling the event loop, the same reason httpx.AsyncClient is used for
WhatsApp's HTTP calls. Used for demo-request notifications and price-alert
confirmations (see notifications.py); settings.smtp_enabled gates whether
this is even attempted."""
import asyncio
import logging
import smtplib
from email.mime.application import MIMEApplication
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText

from app.config import settings

logger = logging.getLogger("trip_planner.platform.email")


class EmailSendError(Exception):
    """Wraps any SMTP failure so callers don't need to know smtplib's
    several distinct exception types."""


def _send_sync(
    to_email: str, subject: str, body: str, html: str | None, from_name: str | None, reply_to: str | None,
    attachments: list[tuple[str, bytes, str]] | None = None,
) -> None:
    if html:
        # multipart/alternative: mail clients that can render HTML show
        # `html`; anything that can't (or a user's "plain text" setting)
        # falls back to `body` instead — never shows raw HTML as text.
        msg: MIMEMultipart | MIMEText = MIMEMultipart("alternative")
        msg.attach(MIMEText(body, "plain"))
        msg.attach(MIMEText(html, "html"))
    else:
        msg = MIMEText(body)
    if attachments:
        # multipart/mixed: the message (plain or alternative) first, then each file as a download.
        outer = MIMEMultipart("mixed")
        outer.attach(msg)
        for filename, data, mime in attachments:
            maintype, _, subtype = mime.partition("/")
            part = MIMEApplication(data, _subtype=subtype or "octet-stream") if maintype == "application" else MIMEApplication(data)
            part.add_header("Content-Disposition", "attachment", filename=filename)
            outer.attach(part)
        msg = outer
    msg["Subject"] = subject
    # The envelope/auth sender is always our own verified address — never
    # the agency's own email in the From header itself, which would be
    # spoofing (fails SPF/DKIM alignment, gets spam-filtered or rejected).
    # `from_name` only changes the DISPLAY name shown next to that address
    # (e.g. "Sunshine Holidays via Plan To Travel <our@address>"); a reply
    # from the recipient goes to `reply_to` (the agency's own inbox), not
    # to us, which is what actually makes this feel agency-branded.
    msg["From"] = f"{from_name} <{settings.smtp_from_email}>" if from_name else settings.smtp_from_email
    msg["To"] = to_email
    if reply_to:
        msg["Reply-To"] = reply_to
    with smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=10) as server:
        server.starttls()
        if settings.smtp_username:
            server.login(settings.smtp_username, settings.smtp_password)
        server.sendmail(settings.smtp_from_email, [to_email], msg.as_string())


async def send_email(
    to_email: str, subject: str, body: str, html: str | None = None,
    *, from_name: str | None = None, reply_to: str | None = None, attachments: list[tuple[str, bytes, str]] | None = None,
) -> None:
    """`attachments` is a list of (filename, bytes, mime type), sent as downloads under the message.

    `body` is the plain-text version (required — also the fallback for
    non-HTML mail clients); pass `html` to additionally send a styled
    version most clients will prefer.

    `from_name`/`reply_to` brand a traveler-facing email as coming from a
    specific agency without actually spoofing their address — see
    _send_sync's docstring for why that distinction matters. Omit both for
    anything sent on the platform's own behalf (demo requests, refund
    emails to the platform team, etc.)."""
    try:
        await asyncio.to_thread(_send_sync, to_email, subject, body, html, from_name, reply_to, attachments)
    except Exception as e:  # noqa: BLE001 — smtplib raises many distinct exception types
        logger.error("Email send failed: %s", e)
        raise EmailSendError(str(e)) from e
