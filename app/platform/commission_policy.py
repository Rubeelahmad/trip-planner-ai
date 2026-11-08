"""The platform fee policy: the one place the rates Plan To Travel charges are decided.

Two models live in the same append-only table (`model` column); the old agency-commission rows are kept as 'legacy' history and are
never resolved for a new quote:
  * 'platform_fee'  the fee an AGENCY owes Plan To Travel on its bookings (a percentage of the supplier total, per agency and product,
                    default 3 %); it is never added to the traveller's price;
  * 'direct_markup' the markup on a DIRECT booking made on the main website (default 3 %), independent of any agency fee;
  * 'agency_markup' (v5) the agency's own markup on a booking made on its site (default 0 %, set per agency by the Super Admin).
From calc version 5 the traveller PAYS the platform fee (it is not refundable) and the agency markup, both shown in the price.
`agency_bps` is kept for legacy rows and is always 0 on new policies: an agency earns no commission from Plan To Travel.

The commission policy below this line is the original description, still true for how a policy is versioned and resolved.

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
MODELS = ("platform_fee", "direct_markup", "agency_markup")


class PolicyError(Exception):
    def __init__(self, message: str, status_code: int = 422):
        super().__init__(message)
        self.message, self.status_code = message, status_code


_RESOLVE_SQL = """
    SELECT * FROM commission_policies
    WHERE model = $4 AND status = 'active' AND effective_from <= $3 AND (effective_to IS NULL OR effective_to > $3)
      AND (agency_id = $1 OR agency_id IS NULL) AND product IN ($2, 'all')
    ORDER BY (agency_id IS NOT NULL) DESC, (product <> 'all') DESC, effective_from DESC, id DESC
    LIMIT 1
"""


async def resolve(agency_id: int | None, product: str, at: datetime | None = None, *, model: str = "platform_fee") -> dict:
    """The policy in force. There is always a global policy (seeded by the schema); if the table was emptied the configured
    default is returned with no id, so pricing never silently falls to zero. `platform_bps` is the rate (the fee, or the direct
    markup); `agency_bps` is always 0 for these models."""
    row = await repo.get_pool().fetchrow(
        _RESOLVE_SQL, agency_id, product if product in PRODUCTS else "all", at or datetime.now(timezone.utc), model if model in MODELS else "platform_fee")
    if row is not None:
        return dict(row)
    return {"id": None, "agency_id": None, "product": "all", "agency_bps": 0, "platform_bps": settings.platform_fee_default_bps,
            "commission_base": "supplier_total", "model": model}


async def resolve_direct(product: str, at: datetime | None = None) -> dict:
    """The markup on a direct booking on the main website. It never looks at an agency's fee: the two are separate rules."""
    return await resolve(None, product, at, model="direct_markup")


def _validate(agency_bps: int, platform_bps: int, product: str, commission_base: str, model: str) -> None:
    if model not in MODELS:
        raise PolicyError("Unknown fee type.")
    if product not in PRODUCTS:
        raise PolicyError("Unknown product.")
    if commission_base not in COMMISSION_BASES:
        raise PolicyError("Unknown fee base.")
    if agency_bps != 0:
        raise PolicyError("Agencies no longer earn a commission from Plan To Travel: only a platform fee can be configured.")
    if not 0 <= platform_bps <= settings.commission_max_bps:
        raise PolicyError(f"The rate must be between 0% and {settings.commission_max_bps / 100:g}%.")


async def create_policy(*, actor_id: int | None, actor_email: str | None, agency_id: int | None, product: str, agency_bps: int, platform_bps: int,
                        commission_base: str = "supplier_total", effective_from: datetime | None = None, effective_to: datetime | None = None,
                        reason: str | None = None, is_exemption: bool = False, model: str = "platform_fee") -> dict:
    _validate(agency_bps, platform_bps, product, commission_base, model)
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
    if model == "direct_markup" and agency_id is not None:
        raise PolicyError("The direct-booking markup applies to the main website, not to one agency.")
    if model == "agency_markup" and agency_id is not None and (await repo.get_agency(agency_id) or {}).get("is_platform_owned"):
        raise PolicyError("Plan To Travel's own site has no agency markup: use the direct-booking markup.")
    row = await repo.get_pool().fetchrow(
        """
        INSERT INTO commission_policies (agency_id, product, agency_bps, platform_bps, commission_base, is_exemption, effective_from, effective_to,
                                         reason, created_by, created_by_email, model)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING *
        """,
        agency_id, product, agency_bps, platform_bps, commission_base, is_exemption, start, effective_to, reason[:500], actor_id, actor_email, model)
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
            "SELECT 1 FROM commission_policies WHERE id <> $1 AND model = $3 AND agency_id IS NULL AND status = 'active' AND product IN ($2, 'all') "
            "AND effective_from <= now() AND (effective_to IS NULL OR effective_to > now())", policy_id, row["product"], row["model"])
        if not other:
            raise PolicyError("This is the only policy in force for everyone, so it can only be replaced: use Replace to set the new rates.", 409)
    if row["effective_from"] > now:
        updated = await pool.fetchrow("UPDATE commission_policies SET status = 'cancelled' WHERE id = $1 RETURNING *", policy_id)
    else:
        updated = await pool.fetchrow("UPDATE commission_policies SET effective_to = $2 WHERE id = $1 RETURNING *", policy_id, now)
    return dict(updated)


async def list_policies(*, agency_id: int | None = None, include_global: bool = True, model: str | None = None) -> list[dict]:
    where, values = [], []
    if agency_id is not None:
        values.append(agency_id)
        where.append(f"(p.agency_id = $1{' OR p.agency_id IS NULL' if include_global else ''})")
    if model is not None:
        values.append(model)
        where.append(f"p.model = ${len(values)}")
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
        item["rate_bps"] = r["platform_bps"] if r["model"] != "legacy" else None       # legacy rows are a different model: no fee rate
        out.append(item)
    return out


async def _is_main_site(agency_id: int) -> bool:
    """True for the platform's own agency, whose bookings are the main website's: they pay the main-website rate and have no agency markup."""
    return bool(await repo.get_pool().fetchval("SELECT is_platform_owned FROM agencies WHERE id = $1", agency_id))


async def agency_fee_config(agency_id: int) -> dict:
    """For one agency (Super Admin's agency page): the fee that applies now per product, whether it is the default or a custom rate,
    when it took effect and who set it, plus this agency's fee history."""
    now = datetime.now(timezone.utc)
    current = {}
    main = await _is_main_site(agency_id)
    for product in ("flight", "hotel"):
        p = await resolve_direct(product, now) if main else await resolve(agency_id, product, now)
        current[product] = {
            "rate_bps": p["platform_bps"], "policy_id": p["id"], "uses_default": p["agency_id"] is None, "fee_base": p["commission_base"],
            "effective_from": p.get("effective_from"), "set_by": p.get("created_by_email"), "reason": p.get("reason"),
            "updated_at": p.get("created_at"),
        }
    return {"agency_id": agency_id, "is_main_site": main, "current": current,
            "history": await list_policies(agency_id=agency_id, include_global=False, model="platform_fee")}


async def agency_view(agency_id: int) -> dict:
    """What an agency may see (read-only): the rates that apply to it now, per product, and the history of policies for it."""
    now = datetime.now(timezone.utc)
    current = {}
    main = await _is_main_site(agency_id)
    for product in ("flight", "hotel"):
        if main:
            # The main website: the traveller pays the main-website rate and nothing else, so there is no agency markup to show, and the
            # fee shown is the rate bookings are really charged (the direct rate, a separate rule from the agency platform fee).
            p = await resolve_direct(product, now)
            markup_bps = 0
        else:
            p = await resolve(agency_id, product, now)
            markup_bps = (await resolve(agency_id, product, now, model="agency_markup"))["platform_bps"]
        current[product] = {"platform_fee_bps": p["platform_bps"], "agency_markup_bps": markup_bps, "fee_base": p["commission_base"], "policy_id": p["id"],
                            "effective_from": p.get("effective_from")}
    history = [{"id": p["id"], "product": p["product"], "platform_fee_bps": p["platform_bps"], "fee_base": p["commission_base"],
                "effective_from": p["effective_from"], "effective_to": p["effective_to"], "state": p["state"], "is_exemption": p["is_exemption"]}
               for p in await list_policies(agency_id=agency_id, model="platform_fee")]
    return {"current": current, "history": history, "editable": False, "is_main_site": main}
