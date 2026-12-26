import asyncio
import json
from fastapi import APIRouter, Depends, Request
from fastapi.responses import StreamingResponse
from app.core.auth import get_current_user
from app.core.realtime import hub

router = APIRouter(prefix="/realtime", tags=["realtime"])

@router.get("/events")
async def events(request: Request, user: dict = Depends(get_current_user)):
    coop_id = user["coop_id"]
    queue = hub.subscribe(coop_id)

    async def stream():
        try:
            yield "event: connected\ndata: {}\n\n"
            while not await request.is_disconnected():
                try:
                    event = await asyncio.wait_for(queue.get(), timeout=20)
                    payload = json.dumps(event, separators=(",", ":"), default=str)
                    yield f"event: update\ndata: {payload}\n\n"
                except asyncio.TimeoutError:
                    yield ": keep-alive\n\n"
        finally:
            hub.unsubscribe(coop_id, queue)

    return StreamingResponse(stream(), media_type="text/event-stream", headers={
        "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no",
        "Connection": "keep-alive",
    })
