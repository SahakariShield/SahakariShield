import os
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from app.api.v1 import auth,transactions,asc,member,recon,exports
app=FastAPI(title="SahakariShield API",version="1.0.0")
app.add_middleware(CORSMiddleware,allow_origins=os.getenv("CORS_ORIGINS","http://localhost:3000").split(","),allow_credentials=True,allow_methods=["GET","POST","OPTIONS"],allow_headers=["Authorization","Content-Type"])
for r in (auth.router,transactions.router,asc.router,member.router,recon.router,exports.router): app.include_router(r,prefix="/api/v1")
@app.get("/health")
async def health(): return {"status":"ok","service":"sahakari-shield-api"}
