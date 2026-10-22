"""The commission policy: the one place the markup on a booking is decided.

Only a Super Admin can create or end a policy (the routers enforce it on the server; the UI is never the control). An agency
cannot change, override or see an editor for any rate. A policy is never edited: a change is a new row whose id is the policy
version, so the table is its own audit history, and a booking snapshots the policy id and rates it was quoted with, so a later
change never touches an existing booking.

Which policy applies to a booking, at a moment in time, for an agency and a product:
  1. a policy for that agency beats a policy for everyone;
  2. a policy for that product beats a policy for "all";
  3. among the rest, the one with the latest effective_from wins (then the highest id).
Cancelled policies, ones not yet effective and ones that have ended are ignored."""
from datetime import datetime, timedelta, timezone

from app.config import settings
from app.platform import repo
from app.platform.pricing import COMMISSION_BASES

PRODUCTS = ("flight", "hotel", "all")


class PolicyError(Exception):
    def __init__(self, message: str, status_code: int = 422):
        super().__init__(message)
        self.message, self.status_code = message, status_code


_RESOLVE_SQL = """
    SELECT * FROM commission_policies
    WHERE status = 'active' AND effective_from <= $3 AND (effective_to IS NULL OR effective_to > $3)
      AND (agency_id = $1 OR agency_id IS NULL) AND product IN ($2, 'all')
    ORDER BY (agency_id IS NOT NULL) DESC, (product <> 'all') DESC, effective_from DESC, id DESC
    LIMIT 1
"""


async def resolve(agency_id: int | None, product: str, at: datetime | None = None) -> dict:
    """The policy in force. There is always a global policy (seeded by the schema); if the table was emptied the configured
    defaults are returned with no id, so pricing never silently falls to zero."""
    row = await repo.get_pool().fetchrow(_RESOLVE_SQL, agency_id, product if product in PRODUCTS else "all", at or datetime.now(timezone.utc))
    if row is not None:
        return dict(row)
    return {"id": None, "agency_id": None, "product": "all", "agency_bps": settings.commission_default_agency_bps,
            "platform_bps": settings.commission_default_platform_bps, "commission_base": "supplier_total"}


def _validate(agency_bps: int, platform_bps: int, product: str, commission_base: str) -> None:
    if product not in PRODUCTS:
        raise PolicyError("Unknown product.")
    if commission_base not in COMMISSION_BASES:
        raise PolicyError("Unknown commission base.")
    for label, bps in (("agency", agency_bps), ("platform", platform_bps)):
        if not 0 <= bps <= settings.commission_max_bps:
            raise PolicyError(f"The {label} commission must be between 0% and {settings.commission_max_bps / 100:g}%.")


async def create_policy(*, actor_id: int | None, actor_email: str | None, agency_id: int | None, product: str, agency_bps: int, platform_bps: int,
                        commission_base: str = "supplier_total", effective_from: datetime | None = None, effective_to: datetime | None = None,
                        reason: str | None = None, is_exemption: bool = False) -> dict:
    _validate(agency_bps, platform_bps, product, commission_base)
    reason = (reason or "").strip()
    if len(reason) < 3:
        raise PolicyError("A reason is required for a commission policy change.")
    now = datetime.now(timezone.utc)
    start = effective_from or now
    if start.tzinfo is None:
        start = start.replace(tzinfo=timezone.utc)
    if start < now - timedelta(minutes=5):
        raise PolicyError("A policy cannot be made effective in the past: existing bookings keep the rates they were quoted at.")
    if effective_to is not None and effective_to <= start:
        raise PolicyError("The end of a policy must be after its start.")
    if agency_id is not None and await repo.get_agency(agency_id) is None:
        raise PolicyError("Agency not found.", 404)
    if is_exemption and agency_id is None:
        raise PolicyError("An exemption applies to one agency.")
    row = await repo.get_pool().fetchrow(
        """
        INSERT INTO commission_policies (agency_id, product, agency_bps, platform_bps, commission_base, is_exemption, effective_from, effective_to,
                                         reason, created_by, created_by_email)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *
        """,
        agency_id, product, agency_bps, platform_bps, commission_base, is_exemption, start, effective_to, reason[:500], actor_id, actor_email)
    return dict(row)


async def end_policy(policy_id: int, *, actor_id: int | None, reason: str | None) -> dict:
    """Ends a policy now (or cancels it if it has not started). The seeded global policy cannot be left without a successor:
    create the replacement first."""
    pool = repo.get_pool()
    row = await pool.fetchrow("SELECT * FROM commission_policies WHERE id = $1", policy_id)
    if row is None or row["status"] != "active":
        raise PolicyError("Policy not found or already ended.", 404)
    now = datetime.now(timezone.utc)
    if row["agency_id"] is None and row["effective_from"] <= now:
        other = await pool.fetchval(
            "SELECT 1 FROM commission_policies WHERE id <> $1 AND agency_id IS NULL AND status = 'active' AND product IN ($2, 'all') "
            "AND effective_from <= now() AND (effective_to IS NULL OR effective_to > now())", policy_id, row["product"])
        if not other:
            raise PolicyError("This is the only policy in force for everyone, so it can only be replaced: use Replace to set the new rates.", 409)
    if row["effective_from"] > now:
        updated = await pool.fetchrow("UPDATE commission_policies SET status = 'cancelled' WHERE id = $1 RETURNING *", policy_id)
    else:
        updated = await pool.fetchrow("UPDATE commission_policies SET effective_to = $2 WHERE id = $1 RETURNING *", policy_id, now)
    return dict(updated)


async def list_policies(*, agency_id: int | None = None, include_global: bool = True) -> list[dict]:
    where, values = [], []
    if agency_id is not None:
        values.append(agency_id)
        where.append(f"(p.agency_id = $1{' OR p.agency_id IS NULL' if include_global else ''})")
    rows = await repo.get_pool().fetch(
        f"SELECT p.*, a.name AS agency_name FROM commission_policies p LEFT JOIN agencies a ON a.id = p.agency_id "
        f"{'WHERE ' + ' AND '.join(where) if where else ''} ORDER BY p.id DESC LIMIT 500", *values)
    now = datetime.now(timezone.utc)
    out = []
    for r in rows:
        item = dict(r)
        item["state"] = ("cancelled" if r["status"] == "cancelled" else "scheduled" if r["effective_from"] > now
                         else "ended" if r["effective_to"] is not None and r["effective_to"] <= now else "in_force")
        item["combined_bps"] = r["agency_bps"] + r["platform_bps"]
        out.append(item)
    return out


async def agency_view(agency_id: int) -> dict:
    """What an agency may see (read-only): the rates that apply to it now, per product, and the history of policies for it."""
    now = datetime.now(timezone.utc)
    current = {}
    for product in ("flight", "hotel"):
        p = await resolve(agency_id, product, now)
        current[product] = {"agency_bps": p["agency_bps"], "platform_bps": p["platform_bps"], "combined_bps": p["agency_bps"] + p["platform_bps"],
                            "commission_base": p["commission_base"], "policy_id": p["id"], "effective_from": p.get("effective_from")}
    history = [{k: p[k] for k in ("id", "product", "agency_bps", "platform_bps", "combined_bps", "commission_base", "effective_from", "effective_to", "state", "is_exemption")}
               for p in await list_policies(agency_id=agency_id)]
    return {"current": current, "history": history, "editable": False}
