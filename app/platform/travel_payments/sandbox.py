"""The sandbox provider: a self-contained, database-backed stand-in for a real payment provider.

It exists so the whole travel flow (checkout, payment, ticketing, refunds, ledger) can be developed and tested without moving
real money. It is refused when ENVIRONMENT=production (see config). It is not a mock of a supplier: Duffel stays the real
supplier integration; only the card payment is simulated. A test payment is completed by `complete_payment` (reached from the
non-production /api/public/sandbox/pay endpoint and the test suite)."""
import secrets
from datetime import datetime, timedelta, timezone

from app.db.pool import get_pool
from app.platform.travel_payments.base import CheckoutSession, ProviderError, ProviderPayment, ProviderRefund

SETTLE_SECONDS = 0


class SandboxProvider:
    name = "sandbox"

    def is_configured(self) -> bool:
        return True

    async def create_checkout(self, *, lead: dict, agency: dict, amount_minor: int, currency: str, description: str,
                              success_url: str | None, cancel_url: str | None) -> CheckoutSession:
        reference = "sbx_pay_" + secrets.token_hex(10)
        await get_pool().execute(
            "INSERT INTO sandbox_payments (reference, amount_minor, currency, description, success_url, cancel_url) VALUES ($1, $2, $3, $4, $5, $6)",
            reference, amount_minor, currency.upper(), description[:200], success_url, cancel_url)
        return CheckoutSession(reference=reference, checkout_url=None)

    async def get_payment(self, reference: str) -> ProviderPayment | None:
        row = await get_pool().fetchrow("SELECT * FROM sandbox_payments WHERE reference = $1", reference)
        if row is None:
            return None
        return ProviderPayment(reference=reference, status=row["status"], amount_minor=int(row["amount_minor"]), currency=row["currency"],
                               created_at=row["created_at"], attempt_failed=bool(row["attempt_failed"]))

    async def cancel_payment(self, reference: str) -> bool:
        done = await get_pool().fetchval(
            "UPDATE sandbox_payments SET status = 'cancelled' WHERE reference = $1 AND status IN ('requires_payment', 'failed') RETURNING 1", reference)
        return bool(done)

    async def list_refunds(self, reference: str) -> list[ProviderRefund]:
        rows = await get_pool().fetch("SELECT id FROM sandbox_refunds WHERE reference = $1 ORDER BY created_at", reference)
        return [await self.get_refund(r["id"]) for r in rows]

    async def create_refund(self, reference: str, amount_minor: int, original_minor: int, *, tag: str, idempotency_key: str) -> str:
        pay = await get_pool().fetchrow("SELECT status, amount_minor FROM sandbox_payments WHERE reference = $1", reference)
        if pay is None or pay["status"] != "paid":
            raise ProviderError("That payment was not collected, so it cannot be refunded.", 400)
        existing = await get_pool().fetchval("SELECT id FROM sandbox_refunds WHERE idempotency_key = $1", idempotency_key)
        if existing:
            return existing                                                    # the same request twice is one refund
        refunded = int(await get_pool().fetchval(
            "SELECT COALESCE(sum(amount_minor), 0) FROM sandbox_refunds WHERE reference = $1 AND status <> 'failed'", reference))
        if amount_minor <= 0 or refunded + amount_minor > int(pay["amount_minor"]):
            raise ProviderError("The refund exceeds what was paid.", 400)
        refund_id = "sbx_ref_" + secrets.token_hex(10)
        await get_pool().execute(
            "INSERT INTO sandbox_refunds (id, reference, amount_minor, tag, idempotency_key, settle_after) VALUES ($1, $2, $3, $4, $5, $6)",
            refund_id, reference, amount_minor, tag, idempotency_key, datetime.now(timezone.utc) + timedelta(seconds=SETTLE_SECONDS))
        return refund_id

    async def get_refund(self, refund_id: str) -> ProviderRefund:
        row = await get_pool().fetchrow("SELECT * FROM sandbox_refunds WHERE id = $1", refund_id)
        if row is None:
            raise ProviderError(f"Refund {refund_id} not found.", 404)
        status = row["status"]
        if status == "pending" and datetime.now(timezone.utc) >= row["settle_after"]:
            await get_pool().execute("UPDATE sandbox_refunds SET status = 'succeeded' WHERE id = $1 AND status = 'pending'", refund_id)
            status = "succeeded"
        return ProviderRefund(id=refund_id, status=status, amount_minor=int(row["amount_minor"]), tag=row["tag"])


async def complete_payment(reference: str, *, succeed: bool = True) -> ProviderPayment | None:
    """Plays the customer completing (or failing) the sandbox checkout. Idempotent: a paid payment stays paid."""
    pool = get_pool()
    if succeed:
        await pool.execute("UPDATE sandbox_payments SET status = 'paid', paid_at = now() WHERE reference = $1 AND status IN ('requires_payment', 'failed')", reference)
    else:
        await pool.execute("UPDATE sandbox_payments SET attempt_failed = true WHERE reference = $1 AND status = 'requires_payment'", reference)
    return await SandboxProvider().get_payment(reference)
