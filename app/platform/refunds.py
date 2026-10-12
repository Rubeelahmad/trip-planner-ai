"""Refund policy + engine — see schema.sql's refund_requests table for the
full data model and app/platform/repo.py's refund functions for the
persistence layer this module sits on top of.

## Policy (the actual business rules live here, not scattered across routers)

- Only agencies a super admin has explicitly marked refund-eligible can
  request a refund at all (agencies.refund_eligible, default FALSE — an
  allowlist, not an opt-out). See app/platform/routers/agency.py's refund
  endpoints, which check this before even quoting a refund.
- Only a PAID invoice with source='agency' is refund-eligible — an
  admin-raised commission invoice represents money already earned for a
  real booking, not a product purchase the agency can "return".
- Refundable within a configurable window of the payment date (default 7
  days — see repo.get_refund_window_days) — not forever, so a request
  can't reach arbitrarily far back.
- The refundable amount is proportional to UNUSED credits, not a flat
  full-or-nothing refund. Credits pool into one balance (never earmarked
  per invoice), so "credits from THIS invoice still unused" is
  approximated as `min(invoice.credits, agency.credits_balance)` — there
  can never be more unused than currently sit in the pool. This also
  naturally zeroes out the refund once the agency has used more credits
  than this invoice granted, which is the right outcome: credits already
  consumed paid for a service already rendered.
- TWO fees are deducted from the CASH refunded (never from the credits
  clawed back), kept as separate line items rather than one blended
  number so an agency can see exactly what each one is for:
  1. A gateway pass-through fee. Paddle and Stripe both keep their own
     transaction fee on a refund — it's never returned to us — so this
     passes that real, non-recoverable cost through rather than the
     platform quietly eating it on every refund. Whenever the invoice has
     a gateway reference, this is an EXACT prediction of what the gateway
     will actually retain (see _predict_gateway_fee_cents — confirmed to
     the cent against live sandbox refunds), not a guess; the configurable
     flat rate (default 5% — repo.get_refund_fee_bps) is only the fallback
     for a manually-paid invoice or a failed gateway lookup.
  2. Plan To Travel's own service fee (configurable %, default 3% — see
     repo.get_refund_platform_fee_bps), charged on top of the above. This
     is the platform's own margin on processing a refund, not a pass-
     through of anyone else's cost.
  Both are meant to be stated plainly in the product's refund policy page,
  not hidden in fine print.

## The state machine — why approving doesn't immediately move money/credits

A Paddle refund adjustment is usually created `pending_approval` and
reviewed by Paddle itself before it actually completes (separate from, and
in addition to, our own admin's review) — it is NOT guaranteed to succeed
the instant we create it. So "the admin approved this request" and "the
refund actually happened" are two different moments, and our own
bookkeeping (credits, invoice status, plan) must only reflect the second
one:

- pending -> processing (start_refund_processing): the admin's decision.
  A real gateway refund/adjustment is created here if there's a gateway
  reference. NOTHING in our own state changes yet.
- processing -> refunded (sync_refund_request confirms gateway success, or
  mark_refund_refunded_manually for a manually-paid invoice): THIS is when
  repo.finalize_refund actually claws back credits, reverts the plan if
  applicable, and marks the invoice refunded.
- processing -> failed (sync_refund_request confirms gateway failure): no
  mutation — nothing happened in our system to undo.
- processing -> cancelled (cancel_refund_request, an admin decision): also
  no mutation, for the same reason — but see its own docstring for the
  real-world caveat about what "cancel" can and cannot undo once a real
  gateway refund has already been created.
- pending -> rejected (reject, unchanged from before): admin declines
  outright, no gateway call ever made.
"""
from app.platform import paddle_gateway, repo, stripe_gateway
from app.platform.paddle_gateway import PaddleGatewayError
from app.platform.stripe_gateway import StripeGatewayError


class RefundError(Exception):
    """Wraps any failure in quoting or processing a refund — both "this
    isn't eligible" (RefundNotEligible) and an underlying gateway failure."""


class RefundNotEligible(RefundError):
    """The invoice/agency itself rules out a refund (not an allowlisted
    agency, wrong source/status, outside the window) — distinct from a
    gateway failure so callers can show a clear reason rather than a
    generic error."""


async def _check_base_eligibility(invoice: dict, agency: dict | None) -> int:
    """The checks that don't depend on how much is actually being refunded
    — shared by quote_refund (a fresh quote) and _assert_still_valid (a
    stored quote, re-checked before it's acted on). Returns window_days
    (the caller needs it either to compute the quote or just to re-use)."""
    if not agency or not agency.get("refund_eligible"):
        raise RefundNotEligible("This agency isn't eligible to request refunds.")
    if invoice["source"] != "agency":
        raise RefundNotEligible("This invoice isn't eligible for a refund request.")
    if invoice["status"] != "paid":
        raise RefundNotEligible("Only a paid invoice can be refunded.")

    window_days = await repo.get_refund_window_days()
    if invoice["paid_at"] and (repo.utcnow() - invoice["paid_at"]).days > window_days:
        raise RefundNotEligible(
            f"This invoice was paid more than {window_days} days ago and is no longer eligible for a refund."
        )
    return window_days


async def _assert_still_valid(invoice: dict, agency: dict | None, stored_credits_clawback: int) -> None:
    """Re-checked right before a STORED quote is actually acted on
    (start_refund_processing) — confirms nothing has changed since the
    agency was shown these exact numbers, WITHOUT recomputing them (see
    that function's docstring for why reusing the stored figures, rather
    than quoting fresh a second time, is what actually guarantees the
    agency gets exactly the number they were shown). The one thing that
    can genuinely go stale between request and approval is credits usage
    in the meantime — if the agency has since burned into what this
    request's clawback assumed was still unused, the stored net_refund_cents
    would overpay for credits no longer there to claw back, so that's
    re-checked explicitly rather than silently reusing a now-wrong number."""
    await _check_base_eligibility(invoice, agency)
    if agency["credits_balance"] < stored_credits_clawback:
        raise RefundNotEligible(
            "This agency has used credits since this request was made, so the original amount is no longer "
            "accurate — ask them to submit a fresh refund request."
        )


async def quote_refund(invoice: dict) -> dict:
    """Computes what WOULD be refunded for a paid invoice without
    mutating anything — used for the agency's pre-submit estimate and the
    admin's pre-approval display. This is also what gets PERMANENTLY
    stored on the refund_requests row the moment the agency submits (see
    repo.create_refund_request) — start_refund_processing deliberately
    reuses those stored numbers rather than quoting again, so the amount
    the agency was shown is guaranteed to be the amount they actually get;
    see its docstring."""
    agency = await repo.get_agency(invoice["agency_id"])
    window_days = await _check_base_eligibility(invoice, agency)

    if invoice["credits"] > 0:
        credits_clawback = min(invoice["credits"], agency["credits_balance"])
        gross_refund_cents = round(invoice["amount_cents"] * credits_clawback / invoice["credits"])
    else:
        # No credits tied to this invoice at all (shouldn't normally
        # happen for a real plan/credit-pack purchase) — nothing to
        # measure "unused" against, so the full amount is still eligible.
        credits_clawback = 0
        gross_refund_cents = invoice["amount_cents"]

    fee_bps = await repo.get_refund_fee_bps()
    platform_fee_bps = await repo.get_refund_platform_fee_bps()
    # Our own fee — fully fixed, fully ours, admin-configurable (default
    # 3%). This is the one guarantee we make outright; it never depends on
    # anything Paddle/Stripe do.
    platform_fee_cents = round(gross_refund_cents * platform_fee_bps / 10_000)

    fee_cents, tax_rate = await _predict_gateway_fee_cents(invoice, gross_refund_cents, platform_fee_cents, fee_bps)
    net_refund_cents = max(0, gross_refund_cents - fee_cents - platform_fee_cents)
    # Purely a breakdown of net_refund_cents for display — e.g. Paddle
    # confirmed a $100.00 sale with a 5% tax rate; a $91.08 refund on it
    # is itself $86.74 (product price) + $4.34 (tax), NOT $91.08 plus
    # separate tax on top. None when the rate isn't known (Stripe exposes
    # no equivalent via its API, a manually-paid invoice, or a failed
    # gateway lookup) — never shown rather than guessed.
    tax_in_net_cents = round(net_refund_cents * tax_rate / (1 + tax_rate)) if tax_rate else None
    return {
        "credits_clawback": credits_clawback,
        "gross_refund_cents": gross_refund_cents,
        "fee_cents": fee_cents,
        "platform_fee_cents": platform_fee_cents,
        "net_refund_cents": net_refund_cents,
        "tax_in_net_cents": tax_in_net_cents,
        # fee_bps is the FALLBACK rate only (repo.get_refund_fee_bps) — for
        # a gateway-attached invoice, fee_cents above was calculated per-
        # transaction (_predict_gateway_fee_cents) and can correspond to a
        # different real percentage. effective_fee_bps is that real rate,
        # for display — never fee_bps next to fee_cents, which could show
        # a mismatched label (e.g. "5%" beside a $5.92 deduction that's
        # really 5.92%).
        "effective_fee_bps": round(fee_cents / gross_refund_cents * 10_000) if gross_refund_cents else 0,
        "fee_bps": fee_bps,
        "platform_fee_bps": platform_fee_bps,
        "window_days": window_days,
    }


async def _predict_gateway_fee_cents(
    invoice: dict, gross_refund_cents: int, platform_fee_cents: int, fallback_fee_bps: int,
) -> tuple[int, float | None]:
    """What we deduct from the refund to cover the gateway's own cut — set
    so that Plan To Travel's platform fee (platform_fee_cents) is the FULL,
    guaranteed net profit actually realized on this refund, not merely an
    estimate of what the gateway keeps. Falls back to a flat estimate (the
    global refund_fee_bps setting) only when there's no gateway reference
    at all (a manually-paid invoice) or the gateway lookup itself fails
    (never worth blocking a refund quote over a transient network error).

    The key fact this corrects for (see
    paddle_gateway.get_original_transaction_fee_cents's docstring for the
    live-data proof): a gateway's fee (and, for Paddle, tax) on the
    ORIGINAL sale is a SUNK, invariant total — refunding only part of a
    sale doesn't reduce it, it just splits which "side" (refunded vs kept)
    it's attributed to. Passing through only the refunded side's share (an
    earlier, narrower version of this fix) left the share attributed to
    whatever we KEPT silently eating into our own margin. Both branches
    below solve for X such that our final realized earnings
    (T - net_refund_cents) net of the gateway's TOTAL fee/tax impact comes
    out to exactly platform_fee_cents.

    Paddle: letting F/Tax/T be the original sale's real fee/tax/total (an
    API call per quote — see get_original_transaction_fee_cents) and
    tax_rate = Tax/T:
        X = (P + F) / (1 - tax_rate) - (T - G) - P
    (confirmed exact against a live sandbox refund: a $100.00 sale with a
    5.5% fee and 5% tax, fully refund-eligible, a $3.00 (3%) platform fee
    → X = $5.92, leaving the agency $91.08, and Plan To Travel's real
    final earnings land on exactly $3.00).

    Stripe: keeps its ENTIRE original fee regardless of refund size (no
    proration, and no separate tax-withheld concept the API exposes) — so
    the fee attributable to the refunded portion is simply F minus
    whatever share is already attributable to the non-refund-eligible
    remainder (T - G, e.g. already-used credits):
        X = F - (T - G)
    clamped to [0, G - P] either way, since a gateway's real fee should
    never be allowed to exceed what's actually available to deduct.

    Returns (fee_cents, tax_rate) — tax_rate is the ORIGINAL sale's real
    tax rate (Tax/T) when known (Paddle only; Stripe exposes no equivalent
    tax-rate concept via its API), so quote_refund can show the agency
    what portion of net_refund_cents is tax without a second gateway call.
    None when unknown (Stripe, a manual invoice, or a failed lookup) —
    callers should just not show a tax breakdown in that case."""
    fallback = round(gross_refund_cents * fallback_fee_bps / 10_000)
    gateway = invoice.get("payment_gateway")
    G, P, T = gross_refund_cents, platform_fee_cents, invoice["amount_cents"]
    try:
        if gateway == "paddle" and invoice.get("paddle_transaction_id"):
            info = await paddle_gateway.get_original_transaction_fee_cents(invoice["paddle_transaction_id"])
            if info is None or not info["total_cents"]:
                return fallback, None
            F, Tax, T = info["fee_cents"], info["tax_cents"], info["total_cents"]
            tax_rate = Tax / T if T else 0
            if tax_rate >= 1:
                return fallback, None
            X = (P + F) / (1 - tax_rate) - (T - G) - P
            return max(0, min(G - P, round(X))), tax_rate
        if gateway == "stripe" and invoice.get("stripe_payment_intent_id"):
            fee = await stripe_gateway.get_original_charge_fee_cents(invoice["stripe_payment_intent_id"])
            if fee is None:
                return fallback, None
            X = fee - (T - G)
            return max(0, min(G - P, round(X))), None
    except (PaddleGatewayError, StripeGatewayError):
        return fallback, None
    return fallback, None


async def start_refund_processing(request_id: int, *, admin_id: int, note: str | None) -> dict:
    """The admin's approval decision — pending -> processing. See this
    module's docstring for why this does NOT yet touch credits, the
    invoice, or the agency's plan.

    Deliberately reuses the numbers ALREADY STORED on the request (set at
    creation time by repo.create_refund_request, from the exact same
    quote_refund the agency was shown before submitting) rather than
    quoting fresh a second time — guaranteeing the agency's net_refund_cents
    is the literal same number end to end, request to payout, not a
    second independent calculation that happens to usually agree with the
    first. _assert_still_valid re-checks eligibility and credits
    sufficiency (the one thing that can genuinely go stale in the
    meantime) WITHOUT recomputing the amounts themselves."""
    req = await repo.get_refund_request(request_id)
    if req is None or req["status"] != "pending":
        raise RefundError("This refund request is no longer pending.")
    invoice = await repo.get_invoice(req["invoice_id"])
    if invoice is None:
        raise RefundError("The underlying invoice no longer exists.")
    agency = await repo.get_agency(req["agency_id"])
    await _assert_still_valid(invoice, agency, req["credits_clawback"])

    credits_clawback = req["credits_clawback"]
    gross_refund_cents = req["gross_refund_cents"]
    fee_cents = req["fee_cents"]
    platform_fee_cents = req["platform_fee_cents"]
    net_refund_cents = req["net_refund_cents"]

    if net_refund_cents <= 0:
        # Nothing to actually move at the gateway (fees consumed the
        # entire amount, or there was never any cash to refund) — finalize
        # immediately rather than leaving a 'processing' row with nothing
        # external to ever confirm.
        await repo.mark_refund_processing(
            request_id, admin_id=admin_id, note=note, gateway_refund_id=None,
            credits_clawback=credits_clawback, gross_refund_cents=gross_refund_cents,
            fee_cents=fee_cents, platform_fee_cents=platform_fee_cents, net_refund_cents=net_refund_cents,
        )
        return await repo.finalize_refund(request_id)

    gateway = invoice.get("payment_gateway")
    gateway_refund_id = None
    if gateway == "stripe" and invoice.get("stripe_payment_intent_id"):
        try:
            gateway_refund_id = await stripe_gateway.refund_payment(
                invoice["stripe_payment_intent_id"], net_refund_cents
            )
        except StripeGatewayError as e:
            raise RefundError(str(e)) from e
    elif gateway == "paddle" and invoice.get("paddle_transaction_id"):
        try:
            gateway_refund_id = await paddle_gateway.refund_transaction(
                invoice["paddle_transaction_id"], net_refund_cents, invoice["amount_cents"]
            )
        except PaddleGatewayError as e:
            raise RefundError(str(e)) from e
    # else: no gateway reference at all (paid manually) — gateway_refund_id
    # stays None; the row still moves to 'processing' so it shows up for
    # mark_refund_refunded_manually once the admin has actually sent the
    # money back themselves.

    return await repo.mark_refund_processing(
        request_id, admin_id=admin_id, note=note, gateway_refund_id=gateway_refund_id,
        credits_clawback=credits_clawback, gross_refund_cents=gross_refund_cents,
        fee_cents=fee_cents, platform_fee_cents=platform_fee_cents, net_refund_cents=net_refund_cents,
    )


async def sync_refund_request(request_id: int) -> dict:
    """Checks the real status with whichever gateway processed this
    refund and finalizes/fails it accordingly — the thing that actually
    answers "did Paddle/Stripe really refund this." A no-op (returns the
    request unchanged) if it isn't 'processing', has no gateway reference
    (manual — use mark_refund_refunded_manually instead), or the gateway
    lookup itself fails transiently (safe to just try again later)."""
    req = await repo.get_refund_request(request_id)
    if req is None:
        raise RefundError("Refund request not found.")
    if req["status"] != "processing" or not req["gateway_refund_id"]:
        return req

    invoice = await repo.get_invoice(req["invoice_id"])
    gateway = invoice.get("payment_gateway") if invoice else None
    actual_gateway_fee_cents = None
    paddle_wallet_delta_cents = None
    try:
        if gateway == "stripe":
            status = await stripe_gateway.get_refund_status(req["gateway_refund_id"])
            succeeded = status == "succeeded"
            failed = status in ("failed", "canceled")
            # Stripe keeps its ENTIRE original fee on any refund, full or
            # partial — not prorated like Paddle's (see
            # get_original_charge_fee_cents's docstring) — so this is what
            # it actually retained for this refund, full stop.
            if succeeded and invoice.get("stripe_payment_intent_id"):
                actual_gateway_fee_cents = await stripe_gateway.get_original_charge_fee_cents(
                    invoice["stripe_payment_intent_id"]
                )
        elif gateway == "paddle":
            details = await paddle_gateway.get_adjustment_details(req["gateway_refund_id"])
            status = details["status"]
            succeeded = status == "approved"
            failed = status in ("rejected", "reversed")
            if succeeded:
                actual_gateway_fee_cents = details["retained_fee_cents"]
                if details["wallet_debit_cents"] is not None:
                    paddle_wallet_delta_cents = -details["wallet_debit_cents"]
        else:
            return req
    except (StripeGatewayError, PaddleGatewayError):
        return req

    try:
        if succeeded:
            return await repo.finalize_refund(
                request_id, actual_gateway_fee_cents=actual_gateway_fee_cents,
                paddle_wallet_delta_cents=paddle_wallet_delta_cents,
            )
        if failed:
            return await repo.mark_refund_failed(request_id, note=f"Gateway reported status: {status}") or req
    except ValueError:
        # Someone else (a concurrent sync, or the admin's own manual
        # confirm) already resolved this between our read above and the
        # write — nothing left to do, just report where it landed.
        return await repo.get_refund_request(request_id) or req
    return req  # still pending_approval on the gateway's own side


async def cancel_refund_request(request_id: int, *, admin_id: int, note: str | None) -> dict:
    updated = await repo.cancel_refund_request(request_id, admin_id=admin_id, note=note)
    if updated is None:
        raise RefundError("This refund request isn't awaiting confirmation, so it can't be cancelled.")
    return updated


async def mark_refund_refunded_manually(request_id: int) -> dict:
    """The admin confirming they've personally sent the money back for an
    invoice that had no payment gateway reference at all (paid manually in
    the first place) — the only case sync_refund_request can never resolve
    on its own, since there's nothing external to check."""
    req = await repo.get_refund_request(request_id)
    if req is None or req["status"] != "processing" or req["gateway_refund_id"]:
        raise RefundError("This isn't a manually-paid refund awaiting confirmation.")
    try:
        return await repo.finalize_refund(request_id)
    except ValueError:
        # A concurrent call (e.g. the agency's own reconciliation loop)
        # already finalized this between our read above and the write —
        # nothing left to do, just report where it landed.
        return await repo.get_refund_request(request_id) or req
