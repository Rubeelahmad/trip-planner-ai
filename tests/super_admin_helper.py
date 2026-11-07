"""Tests that need a super admin borrow THE super admin instead of creating one.

The database allows exactly one super_admin row (uniq_single_super_admin), so a test can't add its own next to the
platform owner. If none exists (a fresh test database) one is created and removed again; if one exists it is left
exactly as it was, and only the audit rows written during the test are removed.
"""
from datetime import datetime, timezone

from app.platform import repo


async def borrow_super_admin(tag: str) -> dict:
    pool = repo.get_pool()
    row = await pool.fetchrow(
        "SELECT id, email, full_name, role, agency_id, avatar_url, is_active, created_at, last_login_at "
        "FROM users WHERE role = 'super_admin' LIMIT 1"
    )
    if row is not None:
        user = dict(row)
        user["_borrowed"] = True
    else:
        user = await repo.create_user(email=f"sa-{tag}@platform.test", password_hash="x", full_name="Test Admin", role="super_admin", agency_id=None)
        user = dict(user)
        user["_borrowed"] = False
    user["_since"] = datetime.now(timezone.utc)
    return user


async def return_super_admin(user: dict) -> None:
    pool = repo.get_pool()
    await pool.execute("DELETE FROM admin_audit_log WHERE admin_user_id = $1 AND created_at >= $2", user["id"], user["_since"])
    if not user["_borrowed"]:
        await pool.execute("DELETE FROM users WHERE id = $1", user["id"])
