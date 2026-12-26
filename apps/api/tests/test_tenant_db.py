from sqlalchemy.engine import make_url

from app.core import tenant_db


def test_tenant_url_preserves_database_credentials(monkeypatch):
    monkeypatch.setattr(
        tenant_db,
        "TENANT_DATABASE_URL",
        "postgresql+asyncpg://tenant_user:tenant_password@db:5432/template_db",
    )

    rendered = tenant_db.tenant_url("ss_org_example")
    parsed = make_url(rendered)

    assert parsed.username == "tenant_user"
    assert parsed.password == "tenant_password"
    assert parsed.database == "ss_org_example"
    assert "tenant_password" in rendered
