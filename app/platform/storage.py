"""File storage for user-uploaded content (package photos) and generated
artifacts (itinerary PDFs) — the database only ever stores a URL, never
file bytes, so large uploads don't bloat Postgres or slow down queries.

Two backends, selected by `settings.storage_provider`:

- **"local"** (the default): writes to `settings.storage_local_dir` on this
  server's own disk, served back via the `/uploads` static mount in
  main.py. Zero setup, but files don't survive a redeploy on most hosting
  platforms and don't work across multiple server instances — fine for
  development, not for production.
- **"s3"**: any S3-compatible object storage — Cloudflare R2, Backblaze B2,
  AWS S3, DigitalOcean Spaces, MinIO — all speak the same API, so one
  boto3 client covers all of them. See README.md's "File storage" section
  for how to get a free bucket on R2 or B2 and exactly which settings to
  set.

Callers never need to know which backend is active: `save_bytes()` returns
a public URL either way.
"""
import logging
import mimetypes
import re
import secrets
from datetime import datetime, timezone
from pathlib import Path

from app.config import settings
from app.platform.hardening import UnsafeURL, assert_public_http_url, sniff_content_type

logger = logging.getLogger("trip_planner.platform.storage")

# Allowlist, not a denylist — an upload is only ever a package photo or a
# generated itinerary PDF, so there's no legitimate reason to accept
# anything else (in particular, nothing executable or HTML-renderable that
# a browser might sniff as a different content type than intended).
ALLOWED_CONTENT_TYPES = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/gif": ".gif",
    "application/pdf": ".pdf",
}
_SAFE_NAME_RE = re.compile(r"[^A-Za-z0-9._-]+")


class UploadRejected(Exception):
    """Raised for a caller/user-facing reason an upload can't be accepted
    (wrong type, too large) — routers translate this straight to a 422."""


class StorageError(Exception):
    """The storage backend itself failed (network/credentials/bucket
    issue) — distinct from UploadRejected so routers can 502 instead of
    422 (it's not the caller's fault)."""


def _validate(content_type: str, data: bytes) -> tuple[str, str]:
    """Returns (extension, content type). The type is decided by the file's
    own magic bytes — the client-declared header is only a hint and must
    agree with them, so an HTML/script payload can't be uploaded under an
    image content type."""
    declared = (content_type or "").split(";")[0].strip().lower()
    if declared not in ALLOWED_CONTENT_TYPES:
        raise UploadRejected(
            f"Unsupported file type {content_type!r}. Allowed: JPEG, PNG, WEBP, GIF images, or PDF."
        )
    max_bytes = settings.max_upload_mb * 1024 * 1024
    if len(data) > max_bytes:
        raise UploadRejected(f"File is too large — the limit is {settings.max_upload_mb} MB.")
    actual = sniff_content_type(data)
    if actual is None or actual != declared:
        raise UploadRejected("The file's contents don't match its declared type.")
    return ALLOWED_CONTENT_TYPES[actual], actual


def _object_key(*, category: str, ext: str, filename_hint: str | None = None) -> str:
    """`category/2026/09/<random>-<slug>.ext` — date-partitioned so a
    bucket browsed by hand stays navigable, random-prefixed so keys are
    never guessable (these are public URLs)."""
    now = datetime.now(timezone.utc)
    slug = ""
    if filename_hint:
        stem = Path(filename_hint).stem[:40]
        slug = "-" + _SAFE_NAME_RE.sub("-", stem).strip("-").lower()
    return f"{category}/{now:%Y/%m}/{secrets.token_urlsafe(12)}{slug}{ext}"


# --- local disk backend -----------------------------------------------------

def _local_base() -> str:
    public = (settings.public_api_base_url or "").rstrip("/")
    return f"{public}/uploads" if public else settings.storage_local_base_url.rstrip("/")


def _local_save(key: str, data: bytes) -> str:
    path = Path(settings.storage_local_dir) / key
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return f"{_local_base()}/{key}"


def is_publicly_reachable(url: str | None) -> bool:
    """False for loopback / private / unresolved-local hosts — such a link
    only works on the machine that serves it, never on a customer's phone."""
    from urllib.parse import urlparse

    host = (urlparse(url or "").hostname or "").lower()
    if not host or host in ("localhost", "0.0.0.0") or host.endswith(".local"):
        return False
    try:
        import ipaddress

        addr = ipaddress.ip_address(host)
        return not (addr.is_private or addr.is_loopback or addr.is_link_local)
    except ValueError:
        return True


def public_url(url: str | None) -> str | None:
    """Rewrites an older stored local URL (saved while the base was
    127.0.0.1) onto the configured public origin; returns the URL
    unchanged when it is already public or no public origin is set."""
    if not url:
        return url
    public = (settings.public_api_base_url or "").rstrip("/")
    local = settings.storage_local_base_url.rstrip("/")
    if public and url.startswith(local + "/"):
        return f"{public}/uploads/{url[len(local) + 1:]}"
    return url


def _local_delete(key: str) -> None:
    path = Path(settings.storage_local_dir) / key
    try:
        path.unlink(missing_ok=True)
    except OSError:
        logger.warning("failed to delete local upload %s", key, exc_info=True)


# --- S3-compatible backend ---------------------------------------------------

_s3_client = None


def _get_s3_client():
    global _s3_client
    if _s3_client is None:
        import boto3
        from botocore.config import Config

        _s3_client = boto3.client(
            "s3",
            endpoint_url=settings.s3_endpoint_url,
            aws_access_key_id=settings.s3_access_key_id,
            aws_secret_access_key=settings.s3_secret_access_key,
            region_name=settings.s3_region,
            config=Config(signature_version="s3v4"),
        )
    return _s3_client


def _s3_save(key: str, data: bytes, content_type: str) -> str:
    import botocore.exceptions

    try:
        _get_s3_client().put_object(
            Bucket=settings.s3_bucket, Key=key, Body=data, ContentType=content_type
        )
    except botocore.exceptions.BotoCoreError as e:
        raise StorageError(f"Upload to cloud storage failed: {e}") from e
    base = settings.s3_public_base_url.rstrip("/")
    return f"{base}/{key}"


def _s3_delete(key: str) -> None:
    import botocore.exceptions

    try:
        _get_s3_client().delete_object(Bucket=settings.s3_bucket, Key=key)
    except botocore.exceptions.BotoCoreError:
        logger.warning("failed to delete s3 upload %s", key, exc_info=True)


def _key_from_url(url: str) -> str | None:
    """Recovers the object key from a URL this module generated, for
    deletion — returns None for anything else (e.g. an agency's externally
    hosted logo URL), which callers should just leave alone."""
    for base in (settings.s3_public_base_url, settings.storage_local_base_url):
        base = (base or "").rstrip("/")
        if base and url.startswith(base + "/"):
            return url[len(base) + 1 :]
    return None


# --- public API ---------------------------------------------------------------

def save_bytes(data: bytes, *, content_type: str, category: str, filename_hint: str | None = None) -> str:
    """Validates and stores an upload, returning its public URL. Raises
    UploadRejected (bad type/too large) or StorageError (backend failure)."""
    ext, content_type = _validate(content_type, data)
    key = _object_key(category=category, ext=ext, filename_hint=filename_hint)
    if settings.storage_enabled:
        return _s3_save(key, data, content_type)
    return _local_save(key, data)


def delete_url(url: str | None) -> None:
    """Best-effort cleanup of a previously-uploaded file (e.g. replacing a
    package photo) — never raises; a missed deletion just leaves an
    orphaned object; it can't corrupt anything since URLs are content-addressed
    with a random key, never reused."""
    if not url:
        return
    key = _key_from_url(url)
    if key is None:
        return
    try:
        if settings.storage_enabled:
            _s3_delete(key)
        else:
            _local_delete(key)
    except Exception:  # noqa: BLE001
        logger.warning("best-effort delete of upload failed for %s", url, exc_info=True)


def guess_content_type(filename: str, fallback: str = "application/octet-stream") -> str:
    return mimetypes.guess_type(filename)[0] or fallback


async def fetch_bytes(url: str | None) -> bytes | None:
    """Reads back a previously-stored file's bytes — used server-side where
    a URL alone isn't enough (e.g. embedding an agency's logo image into a
    generated PDF). Reads straight off disk for the local backend (no
    network hop back to our own server); anything else (S3, or an
    externally-hosted URL like an agency's own logo host) is fetched over
    HTTP. Returns None on any failure — callers treat a missing/unreachable
    logo as "no logo", never a hard error."""
    if not url:
        return None
    key = _key_from_url(url)
    if key is not None and not settings.storage_enabled:
        try:
            return (Path(settings.storage_local_dir) / key).read_bytes()
        except OSError:
            return None
    try:
        import asyncio

        from app.tools.http import new_client

        # External URLs are user-supplied (an agency's own logo host), so
        # refuse anything that resolves to an internal address (SSRF), never
        # follow redirects to one, and cap how much is read.
        await asyncio.to_thread(assert_public_http_url, url)
        limit = 10 * 1024 * 1024
        async with new_client(timeout=10.0, follow_redirects=False) as client:
            async with client.stream("GET", url) as resp:
                if resp.status_code != 200:
                    return None
                buf = bytearray()
                async for chunk in resp.aiter_bytes():
                    buf.extend(chunk)
                    if len(buf) > limit:
                        logger.warning("refusing oversized remote file from %s", url)
                        return None
                return bytes(buf)
    except UnsafeURL:
        logger.warning("blocked fetch of non-public URL %s", url)
    except Exception:  # noqa: BLE001 — a fetch failure just means no logo, not a request failure
        logger.warning("failed to fetch stored file bytes from %s", url, exc_info=True)
    return None


def new_local_dir_ready() -> None:
    """Called once at startup when storage_provider is "local", so the
    directory exists before main.py mounts it as static files (mounting a
    missing directory raises)."""
    Path(settings.storage_local_dir).mkdir(parents=True, exist_ok=True)


__all__ = [
    "ALLOWED_CONTENT_TYPES",
    "UploadRejected",
    "StorageError",
    "save_bytes",
    "delete_url",
    "guess_content_type",
    "new_local_dir_ready",
    "public_url",
    "is_publicly_reachable",
]
