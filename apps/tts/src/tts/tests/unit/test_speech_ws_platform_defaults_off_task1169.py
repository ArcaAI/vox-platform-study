"""TASK-1169 (AC-11, AC-12) — the HTTP and WS endpoints name PLATFORM_DEFAULTS_OFF.

``platform_defaults_off: true`` rides beside ``provider_overrides`` (HTTP body, WS ``init``). When
the flagged chain runs out, HTTP answers 503 ``detail: {code, message}`` and the WS error frame's
code is ``PLATFORM_DEFAULTS_OFF``. Without the field, both stay what they were.
"""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient
from httpx import ASGITransport, AsyncClient

from tts.core.config import Settings
from tts.main import create_app
from tts.routing.router import PLATFORM_DEFAULTS_OFF_MESSAGE
from tts.tests.fakes import FakeEngine, candidate, spec_json, voice_binding

_EN = voice_binding("en-female-1", locale="en-IN")


def _spec() -> dict:
    return spec_json(candidate("azure", voices=[_EN], voice=_EN.id))


def _app(providers: dict | None = None):
    app = create_app(settings_override=Settings(debug=True, internal_access_token=""))
    for name, engine in (providers or {}).items():
        app.state.provider_registry.register(name, engine)
    return app


def _failing() -> dict:
    return {"azure": FakeEngine("azure", native_streaming=False, fail_before_emit=True)}


async def _post(app, **extra) -> object:
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
        return await c.post(
            "/api/v1/audio/speech",
            json={"input": "Hi.", "voice": "en-female-1", "resolved_spec": _spec(), **extra},
        )


class TestHttp:
    @pytest.mark.asyncio
    async def test_a_flagged_run_out_answers_503_with_the_named_code(self) -> None:
        r = await _post(_app(_failing()), platform_defaults_off=True)
        assert r.status_code == 503
        assert r.json()["detail"] == {
            "code": "PLATFORM_DEFAULTS_OFF",
            "message": PLATFORM_DEFAULTS_OFF_MESSAGE,
        }

    @pytest.mark.asyncio
    async def test_a_flagged_request_with_no_engine_answers_the_named_code(self) -> None:
        r = await _post(_app(), platform_defaults_off=True)
        assert r.status_code == 503
        assert r.json()["detail"]["code"] == "PLATFORM_DEFAULTS_OFF"

    @pytest.mark.asyncio
    async def test_without_the_field_the_old_string_detail_stays(self) -> None:
        r = await _post(_app(_failing()))
        assert r.status_code == 503
        assert r.json()["detail"] == "no TTS provider available for this voice"


def _init(**extra) -> dict:
    return {"type": "init", "voice": "en-female-1", "format": "pcm", "resolved_spec": _spec(), **extra}


class TestWebSocket:
    def test_a_flagged_session_with_no_engine_errors_before_ready_with_the_named_code(self) -> None:
        with TestClient(_app()) as client, client.websocket_connect("/api/v1/audio/stream") as ws:
            ws.send_json(_init(platform_defaults_off=True))
            msg = ws.receive_json()
            assert msg == {
                "type": "error",
                "code": "PLATFORM_DEFAULTS_OFF",
                "message": PLATFORM_DEFAULTS_OFF_MESSAGE,
            }

    def test_a_flagged_session_that_runs_out_mid_stream_sends_the_named_code(self) -> None:
        with TestClient(_app(_failing())) as client, client.websocket_connect("/api/v1/audio/stream") as ws:
            ws.send_json(_init(platform_defaults_off=True))
            assert ws.receive_json()["type"] == "ready"
            ws.send_json({"type": "text", "text": "One. "})
            ws.send_json({"type": "end"})
            msg = ws.receive_json()
            assert msg["type"] == "error" and msg["code"] == "PLATFORM_DEFAULTS_OFF"

    def test_an_unflagged_session_keeps_provider_unavailable(self) -> None:
        with TestClient(_app(_failing())) as client, client.websocket_connect("/api/v1/audio/stream") as ws:
            ws.send_json(_init())
            assert ws.receive_json()["type"] == "ready"
            ws.send_json({"type": "text", "text": "One. "})
            ws.send_json({"type": "end"})
            msg = ws.receive_json()
            assert msg["type"] == "error" and msg["code"] == "provider_unavailable"

    def test_an_unflagged_session_with_no_engine_keeps_provider_unavailable(self) -> None:
        with TestClient(_app()) as client, client.websocket_connect("/api/v1/audio/stream") as ws:
            ws.send_json(_init())
            assert ws.receive_json()["code"] == "provider_unavailable"
