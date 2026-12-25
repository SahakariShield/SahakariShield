FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PYTHONPATH=/app

WORKDIR /app

# System libraries required by WeasyPrint.
RUN apt-get update && apt-get install -y --no-install-recommends \
    gcc \
    libffi-dev \
    libpango-1.0-0 \
    libpangoft2-1.0-0 \
    libharfbuzz0b \
    libgdk-pixbuf-2.0-0 \
    libglib2.0-0 \
    shared-mime-info \
    && rm -rf /var/lib/apt/lists/*

COPY . /app
RUN pip install --no-cache-dir .

# Generate Alembic runtime support inside the image so the repository only
# contains the files authorized by the Member 4 build guide.
RUN mkdir -p /app/alembic/versions && \
    printf '%s\n' \
      '[alembic]' \
      'script_location = /app/alembic' \
      'prepend_sys_path = /app' \
      'sqlalchemy.url = postgresql+asyncpg://sahakari_admin:local_admin_password_change_me@db:5432/sahakarishield' \
      > /app/alembic.ini && \
    printf '%s\n' \
      'import asyncio' \
      'import os' \
      'from alembic import context' \
      'from sqlalchemy import pool' \
      'from sqlalchemy.ext.asyncio import async_engine_from_config' \
      'from app.models import Base' \
      'config = context.config' \
      'config.set_main_option("sqlalchemy.url", config.get_main_option("sqlalchemy.url").replace("%", "%%"))' \
      'target_metadata = Base.metadata' \
      'def run_migrations_offline():' \
      '    context.configure(url=config.get_main_option("sqlalchemy.url"), target_metadata=target_metadata, literal_binds=True, dialect_opts={"paramstyle": "named"})' \
      '    with context.begin_transaction():' \
      '        context.run_migrations()' \
      'def do_run_migrations(connection):' \
      '    context.configure(connection=connection, target_metadata=target_metadata, compare_type=True)' \
      '    with context.begin_transaction():' \
      '        context.run_migrations()' \
      'async def run_migrations_online():' \
      '    connectable = async_engine_from_config(config.get_section(config.config_ini_section), prefix="sqlalchemy.", poolclass=pool.NullPool)' \
      '    async with connectable.connect() as connection:' \
      '        await connection.run_sync(do_run_migrations)' \
      '    await connectable.dispose()' \
      'if context.is_offline_mode():' \
      '    run_migrations_offline()' \
      'else:' \
      '    asyncio.run(run_migrations_online())' \
      > /app/alembic/env.py

EXPOSE 8000
