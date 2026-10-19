"""Paddle Billing for agency plan/credit-pack purchases AND (see
create_lead_booking_transaction below) the traveler trip-booking payment
— the merchant-of-record alternative to stripe_gateway.py, for running
real checkouts before the platform has a registered business entity
Stripe would require. See config.py's paddle_* settings for setup.

Paddle is the PRIMARY gateway for both agency billing and traveler
bookings today (settings.booking_payment_gateway governs the latter) —
Stripe stays fully implemented in parallel as the documented future
switch-over once the platform's own Stripe business entity is in place;
flipping that one setting is the whole migration, no code change needed.

Integration shape is fundamentally different from Stripe's, which the
callers (routers/agency.py, the frontend billing page) have to branch on:
- Stripe Checkout is a hosted, redirect-to-a-different-domain page — the
  browser navigates away and Stripe redirects back to success_url/cancel_url.
- Paddle Checkout (Paddle.js) is an inline overlay the buyer never leaves
  the page for — this module only ever creates a `transaction` (the thing
  Paddle Checkout opens for); there is no "checkout URL" to redirect to in
  the normal flow (Paddle does return one, exposed here for the rare case
  the frontend wants a plain link instead of the JS overlay, but the
  primary path is passing the transaction id to Paddle.Checkout.open()).

Idempotency: a transaction's own id is stored on the invoice
(paddle_transaction_id) and reused if still open — same shape as Stripe's
checkout-session reuse. `mark_invoice_paid_via_paddle` (repo.py) is
transactionally idempotent per Paddle event id, mirroring
mark_invoice_paid_via_stripe exactly."""
import hashlib
import hmac
import logging
import time

import httpx
from app.tools.http import new_client

from app.config import settings
from app.platform import notifications, repo
from app.platform.booking_payments import apply_lead_booking_payment

logger = logging.getLogger("trip_planner.platform.paddle_gateway")


class PaddleGatewayError(Exception):
    """Wraps any Paddle API failure so callers don't need to know httpx's
    exception types or Paddle's error response shape."""


class AlreadyPaidError(Exception):
    """Raised by create_transaction when it discovers the invoice's
    existing transaction is already completed — see its docstring for why
    this can happen despite our own DB still saying "pending" (the
    browser-side checkout.completed event is the only thing that would
    have told us otherwise, and unlike Stripe's redirect-based flow, has no
    guaranteed delivery). Callers should treat this as "the invoice is
    paid now" rather than an error to surface to the buyer."""

    def __init__(self, invoice_id: int):
        self.invoice_id = invoice_id
        super().__init__(f"Invoice {invoice_id} was already paid via a prior transaction")


def _headers() -> dict[str, str]:
    return {"Authorization": f"Bearer {settings.paddle_api_key}", "Content-Type": "application/json"}


def extract_transaction_earnings_cents(transaction: dict) -> int | None:
    """What a completed transaction actually credited to our Paddle
    wallet (after Paddle's own fee) — `details.payout_totals.earnings` on
    the transaction resource, whether it came from a direct API fetch
    (_get_transaction) or a `transaction.completed` webhook payload (which
    mirrors the same resource shape). None if the field isn't present for
    any reason — purely best-effort for the self-tracked wallet estimate,
    never worth failing the actual payment-confirmation path over."""
    earnings = ((transaction.get("details") or {}).get("payout_totals") or {}).get("earnings")
    return int(earnings) if earnings is not None else None


async def _get_transaction(transaction_id: str) -> dict | None:
    try:
        async with new_client(timeout=15) as client:
            resp = await client.get(f"{settings.paddle_api_base}/transactions/{transaction_id}", headers=_headers())
        if resp.status_code == 404:
            return None
        resp.raise_for_status()
        return resp.json()["data"]
    except httpx.HTTPError as e:
        raise PaddleGatewayError(str(e)) from e


async def get_original_transaction_fee_cents(transaction_id: str) -> dict | None:
    """The real fee, tax, and total Paddle recorded on the ORIGINAL sale —
    used by refunds.quote_refund to work out exactly how much to deduct so
    Plan To Travel's own platform fee is the FULL, guaranteed net profit on
    a refund, not just an estimate of Paddle's refund-side cut.

    Two things are true about Paddle's fee/tax on a transaction, confirmed
    against a live sandbox refund (a $100.00/5.5%-fee/5%-tax sale, $92.00
    refunded): the ORIGINAL fee and tax are each a SUNK, invariant total —
    however a transaction is later split between "refunded" and "kept", the
    fee attributed to each side always sums back to the one original fee
    (here: $5.06 retained-on-refund + $0.44 fee-on-kept = $5.50 exactly =
    the original fee), and likewise for tax ($4.38 refunded-with-the-
    customer + $0.38 withheld-on-kept = $4.76 exactly = the original tax).
    So the fee we only passed through on the refunded slice (the earlier,
    narrower fix) left the fee+tax on whatever we KEPT silently eating into
    our own margin — quote_refund's formula now accounts for both sides at
    once. Returns None if the transaction can't be found or isn't completed
    yet (nothing in `details` to read) — callers should fall back to the
    flat estimate rather than fail the whole quote over this."""
    transaction = await _get_transaction(transaction_id)
    if transaction is None:
        return None
    payout_totals = (transaction.get("details") or {}).get("payout_totals") or {}
    fee = payout_totals.get("fee")
    tax = payout_totals.get("tax")
    total = payout_totals.get("total")
    if fee is None or tax is None or total is None:
        return None
    return {"fee_cents": int(fee), "tax_cents": int(tax), "total_cents": int(total)}


async def create_transaction(invoice: dict) -> dict:
    """Returns the Paddle transaction dict (in particular its `id`, which
    the frontend passes to Paddle.Checkout.open({transactionId: ...})) for
    a pending invoice, storing the transaction id on it. Reuses an
    existing still-open transaction for the same invoice rather than
    creating a duplicate — same idempotency shape as
    stripe_gateway.create_checkout_session."""
    existing_id = invoice.get("paddle_transaction_id")
    if existing_id:
        try:
            existing = await _get_transaction(existing_id)
        except PaddleGatewayError:
            existing = None
            logger.info("could not retrieve existing Paddle transaction %s; creating a new one", existing_id)
        if existing:
            status = existing.get("status")
            if status in ("draft", "ready"):
                return existing
            if status == "completed":
                # The buyer already paid — most likely our own event-driven
                # sync (the browser's checkout.completed callback) never
                # reached the server, and this is a reopen of the same
                # plan afterward. Settle it now rather than silently
                # creating a second, unpaid transaction that overwrites
                # the only reference to the one that actually has the
                # payment — exactly the bug this guards against.
                paid_invoice = await repo.mark_invoice_paid_via_paddle(
                    invoice["id"], event_id=f"reconcile:{existing_id}", transaction_id=existing_id,
                    earnings_cents=extract_transaction_earnings_cents(existing),
                )
                if paid_invoice:
                    try:
                        agency = await repo.get_agency(paid_invoice["agency_id"])
                        if agency:
                            await notifications.notify_invoice_paid(paid_invoice, agency)
                    except Exception:  # noqa: BLE001 — the payment already committed; a notification failure must not block the reconcile
                        logger.exception("invoice-paid email failed for invoice_id=%s", invoice["id"])
                raise AlreadyPaidError(invoice["id"])

    description = invoice["description"][:150]
    body = {
        "items": [
            {
                "quantity": 1,
                "price": {
                    "description": description,
                    "name": description,
                    "unit_price": {"amount": str(invoice["amount_cents"]), "currency_code": invoice["currency"].upper()},
                    "product": {"name": description, "tax_category": "saas"},
                    # Tax-inclusive, explicitly — without this it falls back
                    # to the Paddle account's own default (which happened to
                    # behave this way too, but isn't guaranteed to stay that
                    # way if that setting is ever changed). This means the
                    # agency is NEVER charged more than invoice.amount_cents
                    # regardless of their billing country — Paddle carves the
                    # applicable VAT/sales tax out of that fixed total rather
                    # than adding it on top (confirmed against two live
                    # sandbox purchases from different countries: a PK buyer
                    # at 0% tax and an AE buyer at 5% VAT both had
                    # `total == unit_price.amount` exactly). A refund/
                    # adjustment on this transaction inherits the same mode
                    # automatically — no separate setting needed there.
                    "tax_mode": "internal",
                },
            }
        ],
        "currency_code": invoice["currency"].upper(),
        # Round-tripped back on every webhook event and in the Paddle.js
        # checkout.completed browser event — this (not a Paddle-assigned
        # customer/session id) is how the webhook and the frontend's
        # completion handler both know which invoice this transaction paid.
        "custom_data": {"invoice_id": str(invoice["id"]), "agency_id": str(invoice["agency_id"])},
    }
    try:
        async with new_client(timeout=15) as client:
            resp = await client.post(f"{settings.paddle_api_base}/transactions", headers=_headers(), json=body)
        resp.raise_for_status()
    except httpx.HTTPStatusError as e:
        raise PaddleGatewayError(f"Could not start checkout with Paddle: {e.response.text[:300]}") from e
    except httpx.HTTPError as e:
        raise PaddleGatewayError(f"Could not start checkout with Paddle: {e}") from e

    data = resp.json()["data"]
    await repo.set_invoice_paddle_transaction(invoice["id"], data["id"])
    return data


async def create_lead_booking_transaction(
    lead: dict, agency: dict, *, amount_cents: int, currency: str, description: str,
) -> tuple[str, str | None]:
    """Returns (transaction_id, checkout_url-or-None) for a traveler to pay
    for their trip directly via Paddle — the public flights/hotels "Book
    now" flow (routers/public.py). Mirrors
    stripe_gateway.create_lead_booking_checkout_session's role exactly,
    but as a one-off Paddle transaction (no invoice row involved, unlike
    create_transaction above): the money lands in the platform's own
    Paddle account, and `custom_data.booking_lead_id` (not `invoice_id`)
    is what the webhook branches on (see routers/paddle_webhook.py).
    `transaction_id` is what the frontend passes to
    Paddle.Checkout.open({transactionId}) — the inline overlay is the
    primary path; `checkout_url` is Paddle's own hosted fallback link for
    the rare case the frontend can't run the JS overlay (e.g. a reopened
    tab), None if Paddle didn't return one."""
    description = description[:150]
    body = {
        "items": [
            {
                "quantity": 1,
                "price": {
                    "description": description,
                    "name": description,
                    "unit_price": {"amount": str(amount_cents), "currency_code": currency.upper()},
                    "product": {"name": description, "tax_category": "saas"},
                    "tax_mode": "internal",
                },
            }
        ],
        "currency_code": currency.upper(),
        "custom_data": {"booking_lead_id": str(lead["id"]), "agency_id": str(agency["id"])},
    }
    try:
        async with new_client(timeout=15) as client:
            resp = await client.post(f"{settings.paddle_api_base}/transactions", headers=_headers(), json=body)
        resp.raise_for_status()
    except httpx.HTTPStatusError as e:
        raise PaddleGatewayError(f"Could not start checkout with Paddle: {e.response.text[:300]}") from e
    except httpx.HTTPError as e:
        raise PaddleGatewayError(f"Could not start checkout with Paddle: {e}") from e

    data = resp.json()["data"]
    await repo.set_lead_paddle_transaction(lead["id"], data["id"])
    checkout_url = (data.get("checkout") or {}).get("url")
    return data["id"], checkout_url


async def sync_lead_booking_transaction(transaction_id: str) -> None:
    """Called right after Paddle's checkout overlay reports completion for
    a traveler "Book Now" transaction (the frontend's checkout.completed
    event handler, via custom_data.booking_lead_id) — proactively checks
    the transaction's actual status and applies it immediately, rather
    than depending entirely on the webhook (routers/paddle_webhook.py),
    which needs PADDLE_WEBHOOK_SECRET configured AND a publicly reachable
    endpoint for Paddle to call — neither of which is guaranteed in local/
    sandbox development. Safe to call any number of times: funnels through
    the same idempotent apply_lead_booking_payment the webhook uses (keyed
    on transaction id), so a retry or a race with a slightly-later webhook
    delivery is a safe no-op. Does nothing (not an error) if the
    transaction isn't actually completed yet — the confirmation page's own
    poll just keeps showing "pending" until it is."""
    transaction = await _get_transaction(transaction_id)
    if transaction is None or transaction.get("status") != "completed":
        return
    amount_total = ((transaction.get("details") or {}).get("totals") or {}).get("total")
    currency = transaction.get("currency_code") or "USD"
    if amount_total is None:
        logger.error("Paddle transaction %s completed but has no totals.total to sync", transaction_id)
        return
    await apply_lead_booking_payment(gateway="paddle", reference=transaction_id, amount_cents=int(amount_total), currency=currency)


async def sync_invoice_status(invoice: dict) -> dict | None:
    """Called right after Paddle's checkout overlay reports completion
    (the frontend's checkout.completed event handler) — proactively checks
    the transaction's actual status and applies it immediately, the same
    "don't wait on the webhook" role as stripe_gateway.sync_invoice_status.
    Safe to call any number of times. Returns the updated invoice, or None
    if nothing changed."""
    transaction_id = invoice.get("paddle_transaction_id")
    if not transaction_id:
        return None
    transaction = await _get_transaction(transaction_id)
    if transaction is None or transaction.get("status") != "completed":
        return None
    paid_invoice = await repo.mark_invoice_paid_via_paddle(
        invoice["id"], event_id=f"sync:{transaction_id}", transaction_id=transaction_id,
        earnings_cents=extract_transaction_earnings_cents(transaction),
    )
    if paid_invoice:
        try:
            agency = await repo.get_agency(paid_invoice["agency_id"])
            if agency:
                await notifications.notify_invoice_paid(paid_invoice, agency)
        except Exception:  # noqa: BLE001 — the payment already committed; a notification failure must not fail this sync
            logger.exception("invoice-paid email failed for invoice_id=%s", invoice["id"])
    return paid_invoice


async def refund_transaction(transaction_id: str, refund_amount_cents: int, original_amount_cents: int) -> str:
    """Creates a refund adjustment on the transaction — a `full` adjustment
    (Paddle refunds the whole thing, no item breakdown needed) when the
    refund covers the entire original charge, a `partial` one (naming the
    specific line item + exact amount) otherwise. Almost always partial in
    practice, since the refund policy (app/platform/refunds.py) prorates
    to unused credits. Returns Paddle's adjustment id."""
    if refund_amount_cents >= original_amount_cents:
        body = {
            "action": "refund",
            "type": "full",
            "transaction_id": transaction_id,
            "reason": "Refund approved per Plan To Travel's refund policy",
        }
    else:
        transaction = await _get_transaction(transaction_id)
        line_items = ((transaction or {}).get("details") or {}).get("line_items") or []
        if not line_items:
            raise PaddleGatewayError("Could not find the original transaction's line item to refund.")
        body = {
            "action": "refund",
            "type": "partial",
            "transaction_id": transaction_id,
            "reason": "Refund approved per Plan To Travel's refund policy",
            "items": [{"item_id": line_items[0]["id"], "type": "partial", "amount": str(refund_amount_cents)}],
        }
    try:
        async with new_client(timeout=15) as client:
            resp = await client.post(f"{settings.paddle_api_base}/adjustments", headers=_headers(), json=body)
        resp.raise_for_status()
    except httpx.HTTPStatusError as e:
        raise PaddleGatewayError(f"Could not refund via Paddle: {e.response.text[:300]}") from e
    except httpx.HTTPError as e:
        raise PaddleGatewayError(f"Could not refund via Paddle: {e}") from e
    return resp.json()["data"]["id"]


async def get_adjustment_details(adjustment_id: str) -> dict:
    """Returns {"status", "retained_fee_cents", "wallet_debit_cents"} —
    used by refunds.sync_refund_request to confirm a refund actually
    completed before our own system claws back credits/reverts the
    invoice, AND to reconcile both (a) how much of Paddle's own fee it
    kept for itself on this refund (separate from, and in addition to,
    our own 3% platform fee — see refunds.py's module docstring), and (b)
    exactly how much this refund debited from our Paddle wallet, for the
    self-tracked paddle_wallet_state estimate (repo.finalize_refund).

    Paddle doesn't re-charge a fresh fee on a refund; it keeps a prorated
    share of the fee it already took on the ORIGINAL transaction,
    proportional to how much of that transaction is being refunded
    (`totals.retained_fee` — confirmed against a live sandbox refund: a
    $44.79 refund of a $49.00/5%-fee sale retained $2.70, i.e. ~91% of the
    original $2.95 fee, matching the ~91% of the sale being refunded).
    `totals.earnings` is the resulting wallet debit (the refund amount
    minus that retained fee — confirmed the same test: $44.79 - $2.70 =
    $42.09). `totals` and `payout_totals` carry the same figures for a
    single-currency adjustment; `totals` is used here since it's always
    present. Paddle has no single GET /adjustments/{id}; this filters the
    list endpoint by id instead."""
    try:
        async with new_client(timeout=15) as client:
            resp = await client.get(
                f"{settings.paddle_api_base}/adjustments", params={"id": adjustment_id}, headers=_headers()
            )
        resp.raise_for_status()
    except httpx.HTTPError as e:
        raise PaddleGatewayError(f"Could not check refund status: {e}") from e
    items = resp.json().get("data") or []
    if not items:
        raise PaddleGatewayError(f"Adjustment {adjustment_id} not found.")
    item = items[0]
    totals = item.get("totals") or {}
    retained_fee = totals.get("retained_fee")
    earnings = totals.get("earnings")
    return {
        "status": item["status"],
        "retained_fee_cents": int(retained_fee) if retained_fee is not None else None,
        "wallet_debit_cents": int(earnings) if earnings is not None else None,
    }


def verify_webhook_signature(payload: bytes, signature_header: str) -> bool:
    """Paddle-Signature header is "ts=<unix_ts>;h1=<hex hmac>" — the
    expected signature is HMAC-SHA256 of "{ts}:{raw body}" keyed by the
    webhook's signing secret (settings.paddle_webhook_secret). Timing-safe
    compare, per Paddle's own documented verification algorithm."""
    try:
        parts = dict(p.split("=", 1) for p in signature_header.split(";"))
        ts, h1 = parts["ts"], parts["h1"]
    except (KeyError, ValueError):
        return False
    # Replay protection: a captured, validly-signed webhook is only good
    # for a few minutes (Paddle's own recommended tolerance is 5).
    try:
        if abs(time.time() - int(ts)) > 300:
            return False
        signed_payload = f"{ts}:{payload.decode('utf-8')}"
    except (ValueError, UnicodeDecodeError):
        return False
    computed = hmac.new(settings.paddle_webhook_secret.encode(), signed_payload.encode(), hashlib.sha256).hexdigest()
    return hmac.compare_digest(computed, h1)
