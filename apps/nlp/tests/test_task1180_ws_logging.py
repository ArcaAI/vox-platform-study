"""TASK-1180 PY-2 — a WebSocket message that fails validation never logs its input.

A pydantic ``ValidationError``'s text echoes ``input_value``, which on this socket
is clinical text, and the old f-string lines also printed the raw session id.
The lines now carry ``error_type`` and ``redact_id(session_id)`` only.
"""

from __future__ import annotations

import asyncio
from typing import Any

from fastapi import WebSocketDisconnect
from hope_obs import redact_id
from pydantic import BaseModel

from nlp.core import websocket_manager as module

CLINICAL = "patient reports crushing chest pain since 4am"
SESSION = "session-raw-7781"


class _Incoming(BaseModel):
    text: int


class _RecordingLogger:
    def __init__(self) -> None:
        self.calls: list[tuple[str, str, dict[str, Any]]] = []

    def __getattr__(self, method: str) -> Any:
        def record(event: str, *args: Any, **kwargs: Any) -> None:
            self.calls.append((method, event, {"args": args, **kwargs}))

        return record


class _FakeSocket:
    def __init__(self, frames: list[str]) -> None:
        self._frames = frames
        self.sent: list[dict[str, Any]] = []

    async def accept(self) -> None:
        return None

    async def receive_text(self) -> str:
        if not self._frames:
            raise WebSocketDisconnect()
        return self._frames.pop(0)

    async def send_json(self, data: dict[str, Any]) -> None:
        self.sent.append(data)

    async def close(self) -> None:
        return None


def test_invalid_message_logs_type_and_hashed_session_only(monkeypatch: Any) -> None:
    recorder = _RecordingLogger()
    monkeypatch.setattr(module, "logger", recorder)

    async def process(raw: dict[str, Any]) -> Any:
        return _Incoming.model_validate(raw)

    socket = _FakeSocket([f'{{"text": "{CLINICAL}"}}'])
    asyncio.run(module.WebSocketManager().handle_connection(socket, SESSION, process))  # type: ignore[arg-type]

    rendered = repr(recorder.calls)
    assert CLINICAL not in rendered
    assert SESSION not in rendered
    failures = [call for call in recorder.calls if call[1] == "nlp.ws.message_failed"]
    assert len(failures) == 1
    method, _event, fields = failures[0]
    assert method == "error"
    assert fields["error_type"] == "ValidationError"
    assert fields["session"] == redact_id(SESSION)
    assert "exc_info" not in fields
    # Every line is a stable dotted event name, never an interpolated message.
    assert all(
        event.startswith("nlp.ws.") and not fields["args"] for _m, event, fields in recorder.calls
    )
