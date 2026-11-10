"""TASK-1169 AC-17 / AC-19 / AC-20 — STT live names PLATFORM_DEFAULTS_OFF.

* The create body accepts ``platform_defaults_off`` at the TOP level (beside
  ``provider_overrides``, never inside the ``extra='forbid'`` resolved spec).
* ``create_session`` on a flagged session whose engines all fail to assemble raises
  ``PlatformDefaultsOffError`` (chained from the engine failure); the route answers
  503 ``{code, message}``. Without the flag it stays 500; a language-mode miss stays 422.
* Mid-session, the controller's one report becomes one coded result-stream entry, and
  the duplex no-fallback entry carries the code instead of being published twice.
"""

from __future__ import annotations

from unittest.mock import AsyncMock, MagicMock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from test_session_manager_start_on import _create, _make_manager  # noqa: E402

from stt.core.exceptions import CloudASRAuthError
from stt.pipeline.dto import AiModelFormat
from stt.pipeline.language_modes import LanguageModeUnsupportedError
from stt.streaming._runtime import clear_runtime, set_session_manager
from stt.streaming.api.routes import router
from stt.streaming.api.schemas import CreateStreamingSessionRequest
from stt.streaming.engine_switch import (
    PLATFORM_DEFAULTS_OFF_CODE,
    PLATFORM_DEFAULTS_OFF_MESSAGE,
    PlatformDefaultsOffError,
)
from stt.streaming.redis_streams import ResultPublisher
from stt.streaming.session_manager import SessionManager
from tests.helpers.resolved_spec import resolved_spec

# --- wire: the request field ------------------------------------------------------------


def test_create_body_accepts_the_flag_beside_the_spec_and_defaults_to_false():
    base = {"session_id": "s", "tenant_id": "t", "resolved_spec": resolved_spec()}
    assert CreateStreamingSessionRequest(**base).platform_defaults_off is False
    flagged = CreateStreamingSessionRequest(**base, platform_defaults_off=True)
    assert flagged.platform_defaults_off is True


# --- route: AC-17 -----------------------------------------------------------------------


@pytest.fixture
def client():
    clear_runtime()
    mgr = AsyncMock()
    mgr.get_voice_profile_seeded = MagicMock(return_value=False)
    mgr.get_language_resolution = MagicMock(return_value=None)
    mgr.get_switch_controller = MagicMock(return_value=None)
    set_session_manager(mgr)
    app = FastAPI()
    app.include_router(router)
    yield TestClient(app), mgr
    clear_runtime()


def _body(**overrides) -> dict:
    body = {"session_id": "sess-1", "tenant_id": "tenant-1", "resolved_spec": resolved_spec()}
    body.update(overrides)
    return body


def test_route_forwards_the_flag_to_the_manager(client):
    http, mgr = client
    mgr.create_session.side_effect = PlatformDefaultsOffError()
    http.post("/internal/streaming/sessions", json=_body(platform_defaults_off=True))
    assert mgr.create_session.await_args.kwargs["platform_defaults_off"] is True


def test_route_maps_a_flagged_run_out_to_503_with_the_code(client):
    http, mgr = client
    mgr.create_session.side_effect = PlatformDefaultsOffError()

    resp = http.post("/internal/streaming/sessions", json=_body(platform_defaults_off=True))

    assert resp.status_code == 503
    assert resp.json()["detail"] == {
        "code": PLATFORM_DEFAULTS_OFF_CODE,
        "message": PLATFORM_DEFAULTS_OFF_MESSAGE,
    }


def test_route_keeps_500_for_an_unflagged_failure(client):
    http, mgr = client
    mgr.create_session.side_effect = RuntimeError("engine load failed")

    resp = http.post("/internal/streaming/sessions", json=_body())

    assert resp.status_code == 500
    assert resp.json()["detail"].startswith("Failed to create streaming session")


# --- manager create: AC-17 --------------------------------------------------------------


@pytest.mark.asyncio
async def test_flagged_primary_failure_with_no_fallback_raises_platform_defaults_off():
    mgr = _make_manager()
    mgr._assemble_session_runtime = AsyncMock(side_effect=CloudASRAuthError("bad key"))

    with pytest.raises(PlatformDefaultsOffError) as info:
        await _create(mgr, fallback_pipeline_id=None, platform_defaults_off=True)

    assert isinstance(info.value.__cause__, CloudASRAuthError)
    mgr.remove_session.assert_awaited()  # still rolled back


@pytest.mark.asyncio
async def test_flagged_primary_and_fallback_both_failing_raises_platform_defaults_off():
    mgr = _make_manager()
    mgr._assemble_session_runtime = AsyncMock(side_effect=CloudASRAuthError("bad key"))

    with pytest.raises(PlatformDefaultsOffError):
        await _create(mgr, fallback_pipeline_id="fb-pipe", platform_defaults_off=True)

    assert mgr._assemble_session_runtime.await_count == 2


@pytest.mark.asyncio
async def test_unflagged_run_out_keeps_the_original_error():
    mgr = _make_manager()
    mgr._assemble_session_runtime = AsyncMock(side_effect=CloudASRAuthError("bad key"))

    with pytest.raises(CloudASRAuthError):
        await _create(mgr, fallback_pipeline_id=None)


@pytest.mark.asyncio
async def test_flagged_language_mode_miss_stays_language_mode_unsupported():
    mgr = _make_manager()
    mgr._assemble_session_runtime = AsyncMock(
        side_effect=LanguageModeUnsupportedError("ml", AiModelFormat.NEMO)
    )

    with pytest.raises(LanguageModeUnsupportedError):
        await _create(mgr, fallback_pipeline_id=None, platform_defaults_off=True)


@pytest.mark.asyncio
async def test_flagged_failure_after_the_engines_loaded_is_not_a_run_out():
    mgr = _make_manager()
    mgr._make_commit_policy = MagicMock(side_effect=RuntimeError("later failure"))

    with pytest.raises(RuntimeError, match="later failure"):
        await _create(mgr, fallback_pipeline_id=None, platform_defaults_off=True)


# --- manager mid-session: AC-19 / AC-20 -------------------------------------------------


@pytest.mark.asyncio
async def test_flagged_session_publishes_one_coded_error_entry_when_nothing_is_left():
    mgr = _make_manager()
    await _create(mgr, fallback_pipeline_id=None, platform_defaults_off=True)
    publisher = mgr._publishers["s1"]
    publisher.publish_error = AsyncMock()
    ctrl = mgr._switch_controllers["s1"]

    for _ in range(3):
        await ctrl.record_failure(CloudASRAuthError("bad key"))

    publisher.publish_error.assert_awaited_once_with(
        PLATFORM_DEFAULTS_OFF_MESSAGE, code=PLATFORM_DEFAULTS_OFF_CODE
    )


@pytest.mark.asyncio
async def test_unflagged_session_publishes_nothing_new():
    mgr = _make_manager()
    await _create(mgr, fallback_pipeline_id=None)
    publisher = mgr._publishers["s1"]
    publisher.publish_error = AsyncMock()

    for _ in range(3):
        await mgr._switch_controllers["s1"].record_failure(CloudASRAuthError("bad key"))

    publisher.publish_error.assert_not_awaited()


async def _duplex_failure(flagged: bool, exc: BaseException) -> AsyncMock:
    mgr = _make_manager()
    await _create(
        mgr, fallback_pipeline_id=None, **({"platform_defaults_off": True} if flagged else {})
    )
    mgr._publishers["s1"].publish_error = AsyncMock()
    mgr._duplex_sessions = {"s1": MagicMock()}
    mgr._duplex_utterance_indices = {}
    await SessionManager._handle_duplex_failure(mgr, "s1", exc)
    return mgr._publishers["s1"].publish_error


@pytest.mark.asyncio
async def test_duplex_no_fallback_entry_gains_the_code_once_when_flagged():
    # A non-arming class: the duplex path's own entry carries the code.
    publish = await _duplex_failure(True, RuntimeError("vendor socket closed"))
    publish.assert_awaited_once()
    assert publish.await_args.kwargs == {"code": PLATFORM_DEFAULTS_OFF_CODE}


@pytest.mark.asyncio
async def test_duplex_arming_failure_is_still_one_entry_when_flagged():
    # An immediate class: the controller already reported, so the duplex entry is not repeated.
    publish = await _duplex_failure(True, CloudASRAuthError("bad key"))
    publish.assert_awaited_once()
    assert publish.await_args.kwargs == {"code": PLATFORM_DEFAULTS_OFF_CODE}


@pytest.mark.asyncio
async def test_duplex_no_fallback_entry_is_unchanged_without_the_flag():
    publish = await _duplex_failure(False, RuntimeError("vendor socket closed"))
    publish.assert_awaited_once()
    assert publish.await_args.kwargs == {}


# --- publish_error carries the code only when given -------------------------------------


@pytest.mark.asyncio
async def test_publish_error_adds_the_code_only_when_given():
    redis = AsyncMock()
    redis.xadd = AsyncMock(return_value=b"1-0")
    publisher = ResultPublisher(redis, "s1", maxlen=100)

    await publisher.publish_error("plain")
    await publisher.publish_error(PLATFORM_DEFAULTS_OFF_MESSAGE, code=PLATFORM_DEFAULTS_OFF_CODE)

    plain = redis.xadd.await_args_list[0].args[1]
    coded = redis.xadd.await_args_list[1].args[1]
    assert plain["type"] == "error" and "code" not in plain
    assert coded["type"] == "error"
    assert coded["code"] == PLATFORM_DEFAULTS_OFF_CODE
    assert coded["message"] == PLATFORM_DEFAULTS_OFF_MESSAGE
