"""Startup bootstrap: default pricing plans (only when the plans table is
empty, so a super admin's edits are never overwritten) and the first super
admin account from SUPER_ADMIN_EMAIL / SUPER_ADMIN_PASSWORD."""
import logging

import asyncpg

from app.config import settings
from app.platform import repo
from app.platform.security import hash_password

logger = logging.getLogger("trip_planner.platform.seed")

# Feature bullets describe only what the product actually does today —
# every plan gets every feature; plans differ only in credit volume and
# billing cycle (no per-plan feature gating exists, so none is advertised).
_CORE = [
    "AI trip planner on your website, in your brand colour",
    "Flight, hotel & package search tabs",
    "Itinerary PDFs with lead capture",
    "Visitor journeys, leads CRM & CSV export",
    "Promote your packages on the marketplace",
    "Team member logins",
]

DEFAULT_PLANS = [
    {
        "code": "starter-monthly",
        "platform_fee_bps": 150,  # tiered: bigger plans pay a smaller fee on bookings
        "max_team_seats": 2,
        "name": "Starter",
        "billing_type": "monthly",
        "price_cents": 4900,
        "included_credits": 300,
        "description": "For independent agents getting started with AI trip planning.",
        "features": ["300 credits every month", *_CORE],
        "sort_order": 10,
    },
    {
        "code": "growth-monthly",
        "platform_fee_bps": 100,  # tiered: bigger plans pay a smaller fee on bookings
        "max_team_seats": 5,
        "name": "Growth",
        "billing_type": "monthly",
        "price_cents": 14900,
        "included_credits": 1500,
        "description": "For growing agencies converting website traffic into bookings.",
        "features": ["1,500 credits every month", "Lower cost per credit than Starter", *_CORE],
        "sort_order": 20,
    },
    {
        "code": "scale-annual",
        "platform_fee_bps": 50,  # tiered: bigger plans pay a smaller fee on bookings
        "max_team_seats": None,
        "name": "Scale (Annual)",
        "billing_type": "annual",
        "price_cents": 149000,
        "included_credits": 20000,
        "description": "Billed yearly — the lowest subscription price per credit, for high-traffic agencies.",
        "features": ["20,000 credits per year", "Lowest subscription cost per credit", *_CORE],
        "sort_order": 30,
    },
    {
        "code": "credits-500",
        "name": "500 credit pack",
        "billing_type": "credits",
        "price_cents": 3900,
        "included_credits": 500,
        "description": "Pay as you go — credits never expire.",
        "features": ["One-time top-up", "Use across all planner features"],
        "sort_order": 40,
    },
    {
        "code": "credits-2000",
        "name": "2,000 credit pack",
        "billing_type": "credits",
        "price_cents": 12900,
        "included_credits": 2000,
        "description": "Best-value top-up for busy seasons.",
        "features": ["One-time top-up", "Use across all planner features", "Lowest per-credit price"],
        "sort_order": 50,
    },
]


async def seed_plans() -> None:
    if await repo.count_plans() > 0:
        return
    for plan in DEFAULT_PLANS:
        try:
            await repo.create_plan(**plan)
        except asyncpg.UniqueViolationError:
            pass  # another worker seeded it concurrently
    logger.info("seeded %d default pricing plans", len(DEFAULT_PLANS))


async def seed_super_admin() -> None:
    email = settings.super_admin_email.strip().lower()
    password = settings.super_admin_password
    if not email or not password:
        if await repo.count_super_admins() == 0:
            logger.warning(
                "No super admin exists and SUPER_ADMIN_EMAIL/SUPER_ADMIN_PASSWORD are not set — "
                "the admin dashboard is unreachable until they are."
            )
        return
    if await repo.count_super_admins() > 0:
        # There is exactly one platform owner. A different SUPER_ADMIN_EMAIL never adds a second one.
        if await repo.get_user_by_email(email) is None:
            logger.warning(
                "A super admin already exists, so SUPER_ADMIN_EMAIL (%s) was NOT created. "
                "Change the existing account's address in the database instead.", email,
            )
        return
    if len(password) < 10:
        logger.error("SUPER_ADMIN_PASSWORD must be at least 10 characters; super admin not created.")
        return
    try:
        await repo.create_user(
            email=email,
            password_hash=await hash_password(password),
            full_name="Platform Admin",
            role="super_admin",
            agency_id=None,
        )
        logger.info("created super admin account for %s", email)
    except asyncpg.UniqueViolationError:
        pass


MAIN_AGENCY_NAME = "Plan To Travel"


async def seed_platform_agency() -> dict | None:
    """Makes sure Plan To Travel's own agency exists, exactly once, and that every record from the main
    website that predates it gets an owner. Idempotent and safe under concurrent startups: the partial
    unique index allows one platform-owned row, found by flag (never slug or name)."""
    existing = await repo.get_platform_agency()
    if existing is None:
        try:
            existing = await repo.create_platform_agency(
                name=MAIN_AGENCY_NAME, slug=settings.main_agency_slug,
                contact_email=settings.super_admin_email.strip().lower() or "hello@plantotravel.com",
            )
            logger.info("created the Plan To Travel main agency (id=%s)", existing["id"])
        except asyncpg.UniqueViolationError:
            existing = await repo.get_platform_agency()  # another worker created it a moment ago
    if existing is not None:
        moved = await repo.assign_unowned_to_platform_agency(existing["id"])
        if any(moved.values()):
            logger.info("assigned legacy direct-traffic records to the main agency: %s", moved)
    return existing


async def run_seed() -> None:
    await seed_plans()
    await seed_super_admin()
    await seed_platform_agency()
    # Requests that were waiting before the notification bell existed still get their alert (idempotent; dismissed ones stay dismissed).
    from app.platform import admin_alerts

    added = await admin_alerts.backfill_pending()
    if added:
        logger.info("added %d admin alert(s) for requests that were already pending", added)
