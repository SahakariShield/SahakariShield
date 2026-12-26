import asyncio
import json
from collections import defaultdict
from typing import Any
from uuid import UUID

class TenantEventHub:
    def __init__(self):
        self._subscribers: dict[str, set[asyncio.Queue]] = defaultdict(set)

    async def publish(self, coop_id: UUID | str, event: dict[str, Any]):
        for queue in tuple(self._subscribers[str(coop_id)]):
            try:
                queue.put_nowait(event)
            except asyncio.QueueFull:
                try:
                    queue.get_nowait()
                    queue.put_nowait({"type": "refresh_required"})
                except asyncio.QueueEmpty:
                    pass

    def subscribe(self, coop_id: UUID | str) -> asyncio.Queue:
        queue: asyncio.Queue = asyncio.Queue(maxsize=100)
        self._subscribers[str(coop_id)].add(queue)
        return queue

    def unsubscribe(self, coop_id: UUID | str, queue: asyncio.Queue):
        subscribers = self._subscribers.get(str(coop_id))
        if subscribers is not None:
            subscribers.discard(queue)
            if not subscribers:
                self._subscribers.pop(str(coop_id), None)

hub = TenantEventHub()

def queue_event(session, coop_id: UUID | str, event_type: str, data: dict | None = None):
    pending = session.info.setdefault("sahakari_realtime_events", [])
    pending.append({"coop_id": str(coop_id), "type": event_type, "data": data or {}})

async def publish_committed_events(session):
    pending = session.info.pop("sahakari_realtime_events", [])
    for event in pending:
        await hub.publish(event["coop_id"], event)
