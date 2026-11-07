"""There is exactly one platform owner: the env account can create the first super admin and never a second."""
import pytest

from app.config import settings
from app.platform import repo, seed


@pytest.fixture
def seeded(monkeypatch):
    created: list[dict] = []
    state = {"count": 0, "emails": set()}

    async def count_super_admins():
        return state["count"]

    async def get_user_by_email(email):
        return {"id": 1, "email": email} if email in state["emails"] else None

    async def create_user(**kw):
        created.append(kw)
        state["count"] += 1
        state["emails"].add(kw["email"])

    async def hash_password(pw):
        return "hashed"

    monkeypatch.setattr(repo, "count_super_admins", count_super_admins)
    monkeypatch.setattr(repo, "get_user_by_email", get_user_by_email)
    monkeypatch.setattr(repo, "create_user", create_user)
    monkeypatch.setattr(seed, "hash_password", hash_password)
    monkeypatch.setattr(settings, "super_admin_email", "owner@plantotravel.co")
    monkeypatch.setattr(settings, "super_admin_password", "A-strong-passphrase-1")
    return created, state


@pytest.mark.asyncio
async def test_first_start_creates_the_one_super_admin(seeded):
    created, _ = seeded
    await seed.seed_super_admin()
    assert [c["email"] for c in created] == ["owner@plantotravel.co"]
    assert created[0]["role"] == "super_admin" and created[0]["agency_id"] is None


@pytest.mark.asyncio
async def test_restart_does_not_add_another(seeded):
    created, _ = seeded
    await seed.seed_super_admin()
    await seed.seed_super_admin()
    assert len(created) == 1


@pytest.mark.asyncio
async def test_changing_the_env_email_never_creates_a_second_super_admin(seeded, monkeypatch):
    created, state = seeded
    await seed.seed_super_admin()
    monkeypatch.setattr(settings, "super_admin_email", "someone-else@plantotravel.co")
    await seed.seed_super_admin()
    assert len(created) == 1
    assert state["count"] == 1


def test_the_schema_enforces_one_super_admin():
    sql = open("app/db/schema.sql", encoding="utf-8").read()
    assert "uniq_single_super_admin" in sql
    assert "WHERE role = 'super_admin'" in sql
