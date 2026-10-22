"""Cross-cutting security hardening: response headers, request-size cap,
log redaction, a production-configuration gate, an SSRF guard for
server-side fetches of user-supplied URLs, and upload content sniffing."""
import ipaddress
import logging
import re
import socket
from urllib.parse import urlparse

from app.config import settings

logger = logging.getLogger("trip_planner.hardening")

# --- response headers ---------------------------------------------------------

_SECURITY_HEADERS = [
    (b"x-content-type-options", b"nosniff"),
    (b"x-frame-options", b"DENY"),
    (b"referrer-policy", b"strict-origin-when-cross-origin"),
    (b"permissions-policy", b"camera=(), microphone=(), geolocation=(), payment=()"),
    (b"cross-origin-opener-policy", b"same-origin"),
    # The API only returns JSON/PDF/images — nothing in it should be able
    # to run script or be framed, even if a response were mis-sniffed.
    (b"content-security-policy", b"default-src 'none'; frame-ancestors 'none'; base-uri 'none'"),
]


class SecurityHeadersMiddleware:
    """Pure-ASGI so it adds no per-request task overhead and can't buffer
    streaming (SSE) responses."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        path = scope["path"]
        is_docs = path in ("/docs", "/redoc", "/openapi.json") or path.startswith("/docs/")
        hsts = settings.environment == "production"

        async def send_wrapper(message):
            if message["type"] == "http.response.start":
                headers = message.setdefault("headers", [])
                present = {k.lower() for k, _ in headers}
                # A response that sets its own frame-ancestors (the invoice PDF, shown in the dashboard's preview) opts out of the
                # blanket X-Frame-Options: DENY, which would otherwise block it everywhere; the CSP is the stricter control.
                own_framing = any(k.lower() == b"content-security-policy" and b"frame-ancestors" in v for k, v in headers)
                for k, v in _SECURITY_HEADERS:
                    if k in present or (own_framing and k == b"x-frame-options"):
                        continue
                    if k == b"content-security-policy" and is_docs:
                        continue  # Swagger UI needs inline script and CDN assets
                    headers.append((k, v))
                if hsts and b"strict-transport-security" not in present:
                    headers.append((b"strict-transport-security", b"max-age=31536000; includeSubDomains"))
            await send(message)

        await self.app(scope, receive, send_wrapper)


class BodySizeLimitMiddleware:
    """Rejects oversized request bodies before they're buffered into
    memory: by Content-Length up front, and by counting streamed chunks
    for chunked uploads that don't declare one."""

    def __init__(self, app, max_bytes: int):
        self.app = app
        self.max_bytes = max_bytes

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or scope["method"] in ("GET", "HEAD", "OPTIONS"):
            await self.app(scope, receive, send)
            return
        declared = dict(scope["headers"]).get(b"content-length")
        if declared and declared.isdigit() and int(declared) > self.max_bytes:
            await self._reject(send)
            return

        received = 0
        too_big = False

        async def limited_receive():
            nonlocal received, too_big
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > self.max_bytes:
                    too_big = True
                    return {"type": "http.request", "body": b"", "more_body": False}
            return message

        responded = False

        async def guarded_send(message):
            nonlocal responded
            if too_big:
                if not responded:
                    responded = True
                    await self._reject(send)
                return
            await send(message)

        await self.app(scope, limited_receive, guarded_send)

    async def _reject(self, send):
        body = b'{"detail":"Request body too large."}'
        await send({"type": "http.response.start", "status": 413,
                    "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())]})
        await send({"type": "http.response.body", "body": body})


# --- log redaction ------------------------------------------------------------

_EMAIL = re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+")
_CREDENTIAL = re.compile(
    r"(?i)\b(bearer|token|authorization|api[_-]?key|secret|password)([\"'=:\s]+)([A-Za-z0-9._\-+/=]{8,})"
)
_LONG_DIGITS = re.compile(r"(?<![\w.])\+?\d[\d\s\-()]{8,}\d(?![\w.])")


def redact(text: str) -> str:
    text = _CREDENTIAL.sub(lambda m: f"{m.group(1)}{m.group(2)}[redacted]", text)
    text = _EMAIL.sub("[email]", text)
    return _LONG_DIGITS.sub("[number]", text)


class RedactingFilter(logging.Filter):
    """Masks emails, phone-like numbers and credential-looking values in
    log lines so a provider error or webhook payload can't leak PII or
    secrets into log storage."""

    def filter(self, record: logging.LogRecord) -> bool:
        try:
            msg = record.getMessage()
        except Exception:  # noqa: BLE001
            return True
        redacted = redact(msg)
        if redacted != msg:
            record.msg, record.args = redacted, ()
        return True


def install_log_redaction() -> None:
    for handler in logging.getLogger().handlers:
        if not any(isinstance(f, RedactingFilter) for f in handler.filters):
            handler.addFilter(RedactingFilter())


# --- production configuration gate --------------------------------------------

def _is_local(url: str) -> bool:
    host = (urlparse(url).hostname or "").lower()
    return host in ("localhost", "127.0.0.1", "0.0.0.0", "::1", "")


def production_config_problems() -> list[str]:
    """Things that must not stay at their development defaults before real
    traffic and real money. Returned (not raised) so tests can assert on
    them; main.py raises when any are present in production."""
    problems: list[str] = []
    if settings.environment != "production":
        return problems
    if not settings.cors_origins_list or any(_is_local(o) for o in settings.cors_origins_list):
        problems.append("CORS_ALLOW_ORIGINS must list your real frontend origin(s), not localhost.")
    if _is_local(settings.frontend_base_url) or not settings.frontend_base_url.startswith("https://"):
        problems.append("FRONTEND_BASE_URL must be your public https:// URL (checkout redirects are built from it).")
    if not settings.whatsapp_token_encryption_key:
        problems.append("WHATSAPP_TOKEN_ENCRYPTION_KEY must be set (it also encrypts stored passenger data).")
    # Paddle bills agencies' software (plans, credit packs) and must be fully live in production. It is never used for travel.
    if not settings.paddle_api_key or not settings.paddle_client_side_token:
        problems.append("PADDLE_API_KEY and PADDLE_CLIENT_SIDE_TOKEN must be set — Paddle bills agency subscriptions.")
    if not settings.paddle_webhook_secret:
        problems.append("PADDLE_WEBHOOK_SECRET must be set so payments can be confirmed.")
    if settings.paddle_environment != "production":
        problems.append("PADDLE_ENVIRONMENT must be 'production' (it is still the sandbox).")
    if settings.allow_stripe and settings.stripe_secret_key and not settings.stripe_webhook_secret:
        problems.append("STRIPE_WEBHOOK_SECRET must be set when Stripe is allowed.")
    if not settings.trusted_hosts_list:
        problems.append("TRUSTED_HOSTS must list the API's public hostname(s).")
    return problems


# --- SSRF guard ---------------------------------------------------------------

class UnsafeURL(ValueError):
    pass


def _ip_is_public(ip: str) -> bool:
    try:
        addr = ipaddress.ip_address(ip)
    except ValueError:
        return False
    return not (addr.is_private or addr.is_loopback or addr.is_link_local or addr.is_multicast
                or addr.is_reserved or addr.is_unspecified)


def assert_public_http_url(url: str) -> None:
    """Raises UnsafeURL unless `url` is http(s) and every address its host
    resolves to is public — blocks loopback, private ranges, link-local
    (cloud metadata at 169.254.169.254) and similar internal targets."""
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise UnsafeURL("Only http(s) URLs are allowed.")
    try:
        infos = socket.getaddrinfo(
            parsed.hostname, parsed.port or (443 if parsed.scheme == "https" else 80), proto=socket.IPPROTO_TCP
        )
    except socket.gaierror as e:
        raise UnsafeURL("URL host could not be resolved.") from e
    if not infos or not all(_ip_is_public(i[4][0]) for i in infos):
        raise UnsafeURL("URL points to a non-public address.")


# --- upload content sniffing --------------------------------------------------

def sniff_content_type(data: bytes) -> str | None:
    """Content type from the file's own magic bytes — never from the
    client-declared header."""
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    if data.startswith(b"%PDF-"):
        return "application/pdf"
    return None
