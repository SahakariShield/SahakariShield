from uuid import uuid4

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app.api.v1 import asc, exports, member, organizations, recon, transactions
from app.api.v1 import auth as auth_api
from app.core.auth import ALLOWED_ROLES, get_current_user
from app.core.db import get_db
from app.core.rls import set_tenant_context
from app.main import app


@pytest.fixture
def client():
    return TestClient(app)


@pytest.mark.parametrize(
    ("method", "path", "body", "files"),
    [
        ("GET", "/api/v1/auth/me", None, None),
        (
            "POST",
            "/api/v1/transactions/validate",
            {"amount_paisa": 10, "entry_type": "DEPOSIT", "channel": "CASH"},
            None,
        ),
        (
            "POST",
            "/api/v1/transactions/commit",
            {"amount_paisa": 10, "entry_type": "DEPOSIT", "channel": "CASH"},
            None,
        ),
        ("GET", "/api/v1/asc/alerts", None, None),
        ("GET", "/api/v1/asc/collusion-graph", None, None),
        ("GET", "/api/v1/asc/weekly-digest", None, None),
        ("GET", "/api/v1/asc/pre-deadline-sweep", None, None),
        (
            "POST",
            f"/api/v1/asc/alerts/{uuid4()}/verdict",
            {"verdict": "CLEARED_WITH_EVIDENCE", "rationale": "Evidence reviewed"},
            None,
        ),
        ("GET", "/api/v1/member/me/exposure", None, None),
        ("GET", "/api/v1/member/me/credit-eligibility", None, None),
        ("POST", "/api/v1/member/me/import-niural-proof", {"proof": {}}, None),
        (
            "POST",
            "/api/v1/recon/upload-csv",
            None,
            {"file": ("statement.csv", b"")},
        ),
        ("GET", "/api/v1/exports/whitepaper.pdf", None, None),
        ("GET", "/api/v1/exports/fcrs", None, None),
        ("POST", "/api/v1/audit/day-end-close", {}, None),
        ("GET", "/api/v1/audit/verify", None, None),
        ("POST", "/api/v1/demo/simulate-dba-tamper", None, None),
        ("POST", "/api/v1/demo/reset", None, None),
    ],
)
def test_every_member_api_endpoint_requires_authentication(client, method, path, body, files):
    response = client.request(method, path, json=body, files=files)

    assert response.status_code == 401


@pytest.mark.parametrize(
    ("method", "path", "body"),
    [
        (
            "POST",
            "/api/v1/platform/organizations",
            {
                "slug": "test-org",
                "display_name": "Test Org",
                "tenant_type": "SACCOS",
            },
        ),
        ("GET", "/api/v1/platform/organizations", None),
        ("PUT", "/api/v1/platform/organizations/test-org/settings", {"settings": {}}),
        ("GET", "/api/v1/platform/settings", None),
        ("PUT", "/api/v1/platform/settings/test-setting", {"settings": {}}),
    ],
)
def test_every_platform_endpoint_requires_platform_key(client, monkeypatch, method, path, body):
    monkeypatch.delenv("PLATFORM_ADMIN_API_KEY", raising=False)

    response = client.request(method, path, json=body)

    assert response.status_code == 403


def test_health_endpoint_is_public(client):
    response = client.get("/health")

    assert response.status_code == 200, response.text
    assert response.json()["status"] == "ok"


def test_login_endpoint_returns_token_for_valid_credentials(client, monkeypatch):
    from types import SimpleNamespace
    from unittest.mock import AsyncMock

    user = SimpleNamespace(
        user_id=uuid4(),
        coop_id=uuid4(),
        role="TELLER",
        email="teller@example.com",
        password_hash="hashed",
    )
    result = SimpleNamespace(scalar_one_or_none=lambda: user)
    db = SimpleNamespace(execute=AsyncMock(return_value=result))

    async def database_session():
        yield db

    app.dependency_overrides[get_db] = database_session
    monkeypatch.setattr(auth_api, "set_tenant_context", AsyncMock())
    monkeypatch.setattr(auth_api, "verify_password", lambda plain, hashed: True)
    monkeypatch.setattr(auth_api, "create_access_token", lambda **claims: "test-token")
    try:
        response = client.post(
            "/api/v1/auth/login",
            json={
                "coop_id": str(user.coop_id),
                "email": user.email,
                "password": "secret",
            },
        )
    finally:
        app.dependency_overrides.pop(get_db, None)

    assert response.status_code == 200, response.text
    assert response.json()["access_token"] == "test-token"


@pytest.mark.asyncio
async def test_all_five_roles_match_every_tenant_route_guard():
    from fastapi.routing import APIRoute

    assert ALLOWED_ROLES == {
        "TELLER",
        "MANAGER",
        "ASC_AUDITOR",
        "DEPOSITOR",
        "AAMA_ADMIN",
        "BOARD_DIRECTOR",
    }
    expected = {
        "POST /auth/login": None,
        "POST /auth/register": None,
        "GET /auth/me": ALLOWED_ROLES,
        "POST /transactions/validate": {"TELLER", "MANAGER", "AAMA_ADMIN"},
        "POST /transactions/commit": {"TELLER", "MANAGER", "AAMA_ADMIN"},
        "POST /transactions/drafts": {"TELLER", "MANAGER", "AAMA_ADMIN"},
        "GET /transactions/drafts": {"MANAGER", "AAMA_ADMIN"},
        "POST /transactions/drafts/{draft_id}/approve": {"MANAGER", "AAMA_ADMIN"},
        "POST /transactions/drafts/{draft_id}/reject": {"MANAGER", "AAMA_ADMIN"},
        "GET /asc/alerts": {"ASC_AUDITOR", "AAMA_ADMIN"},
        "GET /asc/collusion-graph": {"ASC_AUDITOR", "AAMA_ADMIN"},
        "GET /asc/weekly-digest": {"ASC_AUDITOR", "AAMA_ADMIN"},
        "GET /asc/pre-deadline-sweep": {"ASC_AUDITOR", "AAMA_ADMIN"},
        "POST /asc/alerts/{alert_id}/verdict": {"ASC_AUDITOR", "AAMA_ADMIN"},
        "GET /member/me/exposure": {"DEPOSITOR", "MANAGER", "AAMA_ADMIN"},
        "GET /member/me/credit-eligibility": {"DEPOSITOR", "MANAGER", "AAMA_ADMIN"},
        "POST /member/me/import-niural-proof": {"DEPOSITOR", "MANAGER", "AAMA_ADMIN"},
        "POST /recon/upload-csv": {"MANAGER"},
        "GET /exports/whitepaper.pdf": {"MANAGER"},
        "GET /exports/{portal}": {"MANAGER"},
        "POST /platform/organizations": "PLATFORM_KEY",
        "GET /platform/organizations": "PLATFORM_KEY",
        "GET /platform/organizations/public/{slug}": None,
        "GET /member/lookup": {"TELLER", "MANAGER", "AAMA_ADMIN"},
        "PUT /platform/organizations/{slug}/settings": "PLATFORM_KEY",
        "GET /platform/settings": "PLATFORM_KEY",
        "PUT /platform/settings/{setting_key}": "PLATFORM_KEY",
        "POST /audit/day-end-close": {"MANAGER"},
        "GET /audit/verify": {"ASC_AUDITOR", "AAMA_ADMIN"},
        "GET /verify/{leaf_hash}": None,
        "POST /demo/simulate-dba-tamper": {"MANAGER", "AAMA_ADMIN"},
        "POST /demo/reset": {"MANAGER", "AAMA_ADMIN"},
    }
    routers = (
        auth_api.router,
        transactions.router,
        asc.router,
        member.router,
        recon.router,
        exports.router,
        organizations.router,
        __import__("app.api.v1.audit", fromlist=["router"]).router,
    )
    actual = {}
    route_guards = {}
    for router in routers:
        for route in router.routes:
            if not isinstance(route, APIRoute):
                continue
            for method in route.methods:
                key = f"{method} {route.path}"
                user_dependency = next(
                    (
                        dependency
                        for dependency in route.dependant.dependencies
                        if dependency.name == "user"
                    ),
                    None,
                )
                if route.path.startswith("/platform/") and route.path != "/platform/organizations/public/{slug}":
                    actual[key] = "PLATFORM_KEY"
                elif user_dependency is None:
                    actual[key] = None
                elif user_dependency.call is get_current_user:
                    actual[key] = ALLOWED_ROLES
                else:
                    roles = next(
                        cell.cell_contents
                        for cell in user_dependency.call.__closure__
                        if isinstance(cell.cell_contents, list)
                    )
                    actual[key] = set(roles)
                    route_guards[key] = (user_dependency.call, set(roles))

    assert actual == expected
    for dependency, allowed_roles in route_guards.values():
        for role in ALLOWED_ROLES:
            user = {"role": role}
            if role in allowed_roles:
                assert await dependency(user=user) == user
            else:
                with pytest.raises(HTTPException) as exc:
                    await dependency(user=user)
                assert exc.value.status_code == 403


@pytest.mark.asyncio
async def test_tenant_context_cannot_override_organization_session():
    from unittest.mock import AsyncMock

    tenant_id = uuid4()
    session = AsyncMock()
    session.scalar.return_value = str(tenant_id)

    with pytest.raises(HTTPException) as exc:
        await set_tenant_context(session, uuid4())

    assert exc.value.status_code == 403
    session.execute.assert_not_awaited()


@pytest.mark.asyncio
async def test_tenant_context_sets_the_expected_transaction_local_id():
    from unittest.mock import AsyncMock

    tenant_id = uuid4()
    session = AsyncMock()
    session.scalar.return_value = str(tenant_id)

    await set_tenant_context(session, tenant_id)

    session.execute.assert_awaited_once()
    assert session.execute.await_args.args[1] == {"tenant_id": str(tenant_id)}
