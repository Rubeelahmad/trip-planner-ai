"""Reconciliation: internal records checked against each other (and against the payment provider where a call is cheap), so a
discrepancy is visible instead of hidden. Read-only: it never fixes, deletes or rewrites a financial record. A finding is
something for a person to look at. See docs/COMMISSIONS_AND_EARNINGS.md."""
from app.db.pool import get_pool

_CHECKS = [
    ("paid_without_invoice", "high", "A booking was paid but has no invoice.",
     """SELECT b.public_ref, 'No invoice exists for this paid booking.' AS detail FROM bookings b
        WHERE b.payment_status = 'succeeded' AND NOT EXISTS (SELECT 1 FROM booking_invoices i WHERE i.booking_id = b.id AND i.kind = 'invoice')"""),
    ("accrual_missing", "high", "A paid booking has commission but no earnings accrual.",
     """SELECT b.public_ref, 'Commission ' || (b.agency_commission_minor + b.platform_commission_minor) || ' (minor units) was never accrued.' AS detail FROM bookings b
        WHERE b.payment_status = 'succeeded' AND (b.agency_commission_minor + b.platform_commission_minor) > 0
          AND NOT EXISTS (SELECT 1 FROM earnings_ledger e WHERE e.booking_id = b.id AND e.entry_type = 'accrual')"""),
    ("accrual_differs_from_snapshot", "high", "The earnings accrual does not match the commission snapshotted on the booking.",
     """SELECT b.public_ref, 'Snapshot agency/platform ' || b.agency_commission_minor || '/' || b.platform_commission_minor || ' vs ledger ' ||
               COALESCE(sum(e.amount_minor) FILTER (WHERE e.beneficiary = 'agency' AND e.entry_type = 'accrual'), 0) || '/' ||
               COALESCE(sum(e.amount_minor) FILTER (WHERE e.beneficiary = 'platform' AND e.entry_type = 'accrual'), 0) AS detail
        FROM bookings b JOIN earnings_ledger e ON e.booking_id = b.id GROUP BY b.id
        HAVING COALESCE(sum(e.amount_minor) FILTER (WHERE e.beneficiary = 'agency' AND e.entry_type = 'accrual'), 0) <> b.agency_commission_minor
            OR COALESCE(sum(e.amount_minor) FILTER (WHERE e.beneficiary = 'platform' AND e.entry_type = 'accrual'), 0) <> b.platform_commission_minor"""),
    ("refunded_differs_from_refunds", "high", "The booking's refunded amount differs from its completed refunds.",
     """SELECT b.public_ref, 'Booking says ' || b.refunded_minor || ', completed refunds total ' || COALESCE(sum(r.approved_cents), 0) AS detail
        FROM bookings b LEFT JOIN booking_refund_requests r ON r.payment_reference = b.payment_reference AND r.status = 'succeeded'
        GROUP BY b.id HAVING b.refunded_minor <> COALESCE(sum(r.approved_cents), 0)"""),
    ("reversal_missing", "high", "A completed refund has no matching commission reversal.",
     """SELECT r.public_ref, 'Refund ' || r.public_ref || ' completed with no earnings reversal.' AS detail FROM booking_refund_requests r
        JOIN bookings b ON b.payment_reference = r.payment_reference
        WHERE r.status = 'succeeded' AND EXISTS (SELECT 1 FROM earnings_ledger e WHERE e.booking_id = b.id AND e.entry_type = 'accrual')
          AND NOT EXISTS (SELECT 1 FROM earnings_ledger e WHERE e.refund_request_id = r.id)"""),
    ("refunded_beyond_paid", "high", "More was refunded than was paid.",
     """SELECT b.public_ref, 'Refunded ' || b.refunded_minor || ' of ' || b.paid_minor AS detail FROM bookings b WHERE b.refunded_minor > b.paid_minor"""),
    ("paid_but_supplier_failed", "medium", "Paid, but the airline or hotel side failed and no refund is in progress.",
     """SELECT b.public_ref, 'Supplier status ' || b.supplier_status || '; refund status ' || b.refund_status AS detail FROM bookings b
        WHERE b.payment_status = 'succeeded' AND b.supplier_status = 'failed' AND b.refund_status IN ('none', 'rejected')"""),
    ("refund_stuck_processing", "medium", "A refund has been processing for more than 48 hours.",
     """SELECT r.public_ref, 'Processing since ' || r.updated_at::text AS detail FROM booking_refund_requests r WHERE r.status = 'processing' AND r.updated_at < now() - interval '48 hours'"""),
    ("refund_review_overdue", "medium", "A refund request is past its review deadline.",
     """SELECT r.public_ref, 'Review was due ' || r.review_due_at::text AS detail FROM booking_refund_requests r
        WHERE r.status IN ('requested', 'under_review') AND r.review_due_at IS NOT NULL AND r.review_due_at < now()"""),
    ("dispute_open", "high", "A card dispute is open on a payment.",
     """SELECT b.public_ref, 'Open payment dispute case.' AS detail FROM booking_cases c JOIN bookings b ON b.payment_reference = c.payment_reference
        WHERE c.kind = 'payment_dispute' AND c.status <> 'resolved'"""),
    ("settlement_draft_old", "low", "A settlement has been left in draft for more than 14 days.",
     """SELECT 'settlement #' || s.id AS public_ref, 'Draft since ' || s.created_at::text AS detail FROM earnings_settlements s WHERE s.status = 'draft' AND s.created_at < now() - interval '14 days'"""),
    ("paid_differs_from_total", "medium", "The amount collected differs from the booking total.",
     """SELECT b.public_ref, 'Paid ' || b.paid_minor || ' vs total ' || b.total_minor AS detail FROM bookings b WHERE b.payment_status = 'succeeded' AND b.paid_minor < b.total_minor"""),
]


async def run(limit_per_check: int = 100) -> dict:
    pool = get_pool()
    findings = []
    for code, severity, title, sql in _CHECKS:
        rows = await pool.fetch(f"{sql} LIMIT {int(limit_per_check)}")
        for r in rows:
            findings.append({"check": code, "severity": severity, "title": title, "reference": r["public_ref"], "detail": r["detail"]})
    order = {"high": 0, "medium": 1, "low": 2}
    findings.sort(key=lambda f: (order[f["severity"]], f["check"], f["reference"]))
    return {"count": len(findings), "findings": findings, "checks": [{"check": c, "severity": s, "title": t} for c, s, t, _ in _CHECKS]}
