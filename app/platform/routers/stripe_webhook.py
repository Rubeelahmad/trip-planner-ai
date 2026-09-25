"""Stripe webhook endpoint. Unauthenticated by design (Stripe calls it
directly) — trust comes entirely from verifying the Stripe-Signature
header against STRIPE_WEBHOOK_SECRET, never from anything in the request
otherwise. Returns 200 for anything it doesn't need to act on (an
unrecognized event type, or one for an invoice it can't find) so Stripe
doesn't keep retrying something that will never succeed differently;
returns non-2xx only for "please resend this" cases (bad signature, no
invoice id in metadata, a DB error) so Stripe's automatic retry actually
helps recover from a transient failure.
"""
import logging

import stripe
from fastapi import APIRouter, Header, HTTPException, Request

from app.config import settings
from app.platform import repo, stripe_gateway

logger = logging.getLogger("trip_planner.platform.stripe_webhook")

router = APIRouter(prefix="/api/stripe", tags=["stripe"])


@router.post("/webhook")
async def webhook(request: Request, stripe_signature: str | None = Header(default=None)):
    if not settings.stripe_webhooks_enabled:
        # No STRIPE_WEBHOOK_SECRET configured — nothing should be calling
        # this yet. The core payment flow doesn't depend on it (see
        # settings.stripe_webhook_secret's docstring), so failing closed
        # here rather than trying to verify against an empty secret just
        # means this optional belt-and-suspenders path is off, not that
        # payments are broken.
        raise HTTPException(status_code=404, detail="Not found")
    if not stripe_signature:
        raise HTTPException(status_code=400, detail="Missing Stripe-Signature header.")

    payload = await request.body()
    try:
        event = stripe_gateway.construct_webhook_event(payload, stripe_signature)
    except stripe.error.SignatureVerificationError:
        logger.warning("Stripe webhook signature verification failed")
        raise HTTPException(status_code=400, detail="Invalid signature.")
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid payload.")

    if event["type"] == "checkout.session.completed":
        session = event["data"]["object"]
        invoice_id_raw = (session.get("metadata") or {}).get("invoice_id") or session.get("client_reference_id")
        if not invoice_id_raw:
            logger.error("checkout.session.completed with no invoice_id in metadata (session %s)", session.get("id"))
            return {"received": True}  # nothing we can act on; don't ask Stripe to retry forever
        try:
            invoice_id = int(invoice_id_raw)
        except (TypeError, ValueError):
            logger.error("checkout.session.completed with unparseable invoice_id %r", invoice_id_raw)
            return {"received": True}

        if session.get("payment_status") != "paid":
            # e.g. an async payment method still pending — wait for the
            # subsequent event (Stripe sends another completed/updated
            # event once it actually settles) rather than granting credits early.
            return {"received": True}

        try:
            await repo.mark_invoice_paid_via_stripe(
                invoice_id,
                event_id=event["id"],
                event_type=event["type"],
                payment_intent_id=session.get("payment_intent"),
            )
        except Exception:  # noqa: BLE001 — a DB hiccup should make Stripe retry, not silently drop the payment
            logger.exception("failed to apply checkout.session.completed for invoice_id=%s", invoice_id)
            raise HTTPException(status_code=500, detail="Temporary error — please retry.")

    # Other event types (payment_intent.*, charge.*, etc.) aren't needed by
    # this flow — Checkout Sessions in "payment" mode report everything we
    # act on via checkout.session.completed.
    return {"received": True}
