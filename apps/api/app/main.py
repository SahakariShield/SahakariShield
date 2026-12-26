import os
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.v1 import auth, transactions, asc, member, recon, exports, organizations, audit, realtime
from app.core.db import dispose_db
from app.core.tenant_db import initialize_core_database


@asynccontextmanager
async def lifespan(app: FastAPI):
    await initialize_core_database()
    try:
        yield
    finally:
        await dispose_db()


app = FastAPI(title="SahakariShield API", version="1.1.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=os.getenv("CORS_ORIGINS", "http://localhost:3000").split(","),
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "OPTIONS"],
    allow_headers=[
        "Authorization",
        "Content-Type",
        "X-Organization-ID",
        "X-Platform-Admin-Key",
    ],
)
for router in (
    auth.router,
    transactions.router,
    asc.router,
    member.router,
    recon.router,
    exports.router,
    organizations.router,
    audit.router,
    realtime.router,
):
    app.include_router(router, prefix="/api/v1")


@app.get("/health")
async def health():
    return {"status": "ok", "service": "sahakari-shield-api"}

