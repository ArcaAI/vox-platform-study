"""TASK-1184 W4 (AC-5, OD-5/OD-16/OD-19) — a session over capacity is refused with 429.

* The create route answers **429** + ``Retry-After`` with a typed detail
  (``code: STT_CAPACITY_EXCEEDED``, ``scope``, ``used``, ``limit``,
  ``retryAfterSeconds``) that the gateway maps to its own 429 and the WS path to
  close 1013.
* ``SessionManager.create_session`` takes the fleet decision (Redis) after the local
  ``CapacityGuard``; a fleet refusal gives the local slot back.
* The per-tenant cap arrives on the request (``tenant_max_streams``), resolved by the
  gateway; the fleet cap is the control-plane ``capacity_max_streams``.
* Redis unreachable → the local guard alone decides (fail open to the bootstrap
  floor), and the skip is visible.
"""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import fakeredis
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from test_session_manager_start_on import _create, _make_manager  # noqa: E402

from stt.core.exceptions import StreamingCapacityExceededError
from stt.streaming._runtime import clear_runtime, set_session_manager
from stt.streaming.api.routes import router
from stt.streaming.api.schemas import CreateStreamingSessionRequest
from stt.streaming.capacity_guard import CapacityGuard
from stt.streaming.fleet_admission import FleetAdmission
from tests.helpers.resolved_spec import resolved_spec

# --- the typed error -------------------------------------------------------------------


def test_the_error_carries_a_stable_code_and_its_wire_detail():
    exc = StreamingCapacityExceededError(scope="tenant", used=4, limit=4, retry_after_s=10)

    assert exc.error_code == "STT_CAPACITY_EXCEEDED"
    assert exc.detail() == {
        "code": "STT_CAPACITY_EXCEEDED",
        "scope": "tenant",
        "used": 4,
        "limit": 4,
        "retryAfterSeconds": 10,
        "message": exc.detail()["message"],
    }


# --- wire: the request field -----------------------------------------------------------


def test_the_create_body_carries_the_resolved_per_tenant_cap():
    base = {"session_id": "s", "tenant_id": "t", "resolved_spec": resolved_spec()}
    assert CreateStreamingSessionRequest(**base).tenant_max_streams is None
    assert CreateStreamingSessionRequest(**base, tenant_max_streams=3).tenant_max_streams == 3
    with pytest.raises(ValueError):
        CreateStreamingSessionRequest(**base, tenant_max_streams=-1)


# --- route ------------------------------------------------------------------------------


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


def test_route_answers_429_with_retry_after_and_the_typed_detail(client):
    http, mgr = client
    mgr.create_session.side_effect = StreamingCapacityExceededError(
        scope="fleet", used=20, limit=20, retry_after_s=10
    )

    resp = http.post("/internal/streaming/sessions", json=_body())

    assert resp.status_code == 429
    assert resp.headers["Retry-After"] == "10"
    detail = resp.json()["detail"]
    assert detail["code"] == "STT_CAPACITY_EXCEEDED"
    assert (detail["scope"], detail["used"], detail["limit"]) == ("fleet", 20, 20)
    assert detail["retryAfterSeconds"] == 10


def test_route_forwards_the_per_tenant_cap_to_the_manager(client):
    http, mgr = client
    mgr.create_session.side_effect = StreamingCapacityExceededError(
        scope="tenant", used=2, limit=2, retry_after_s=10
    )

    http.post("/internal/streaming/sessions", json=_body(tenant_max_streams=2))

    assert mgr.create_session.await_args.kwargs["tenant_max_streams"] == 2


# --- SessionManager.create_session -------------------------------------------------------


def _admission_manager(redis, *, local_cap: int = 10):
    mgr = _make_manager()
    mgr._capacity_guard = CapacityGuard(local_cap)
    mgr._fleet_admission = FleetAdmission(redis)
    mgr._fleet_leases = {}
    mgr._profile = SimpleNamespace(max_concurrent_streams=local_cap)
    mgr._heartbeat_ttl_s = 30
    mgr._heartbeat_interval_s = 10
    return mgr


def _settings(fleet_cap: int):
    return patch(
        "stt.streaming.admission.get_settings",
        return_value=SimpleNamespace(capacity_max_streams=fleet_cap),
    )


async def test_the_n_plus_first_session_is_refused_across_workers():
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    a, b = _admission_manager(redis), _admission_manager(redis)
    a._worker_id, b._worker_id = "w-a", "w-b"

    with _settings(fleet_cap=2):
        await _create(a, session_id="s1")
        await _create(b, session_id="s2")
        with pytest.raises(StreamingCapacityExceededError) as refused:
            await _create(a, session_id="s3")

    assert (refused.value.scope, refused.value.used, refused.value.limit) == ("fleet", 2, 2)
    assert refused.value.retry_after_s == 10  # the heartbeat interval: when slots reconcile
    # The local slot taken before the fleet said no is given back.
    assert a._capacity_guard.active_count == 1


async def test_a_tenant_at_its_cap_is_refused_while_another_tenant_is_admitted():
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    mgr = _admission_manager(redis)

    with _settings(fleet_cap=0):
        await _create(mgr, session_id="a1", tenant_id="tenant-a", tenant_max_streams=1)
        with pytest.raises(StreamingCapacityExceededError) as refused:
            await _create(mgr, session_id="a2", tenant_id="tenant-a", tenant_max_streams=1)
        await _create(mgr, session_id="b1", tenant_id="tenant-b", tenant_max_streams=1)

    assert refused.value.scope == "tenant"
    assert set(mgr._fleet_leases) == {"a1", "b1"}


async def test_the_local_guard_refusal_is_typed_too():
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    mgr = _admission_manager(redis, local_cap=1)

    with _settings(fleet_cap=0):
        await _create(mgr, session_id="s1")
        with pytest.raises(StreamingCapacityExceededError) as refused:
            await _create(mgr, session_id="s2")

    assert (refused.value.scope, refused.value.used, refused.value.limit) == ("worker", 1, 1)


async def test_redis_unreachable_fails_open_to_the_local_guard():
    broken = MagicMock()
    broken.eval = AsyncMock(side_effect=ConnectionError("redis down"))
    mgr = _admission_manager(broken)

    with _settings(fleet_cap=1):
        await _create(mgr, session_id="s1")
        await _create(mgr, session_id="s2")  # the fleet cap could not be read: local decides

    assert mgr._capacity_guard.active_count == 2
    assert mgr._fleet_leases == {}


async def test_releasing_a_session_gives_its_fleet_slot_back():
    from stt.streaming.admission import release_session_admission

    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    mgr = _admission_manager(redis)

    with _settings(fleet_cap=1):
        await _create(mgr, session_id="s1")
        await release_session_admission(mgr, "s1")
        await mgr._capacity_guard.release("s1")
        await _create(mgr, session_id="s2")

    assert set(mgr._fleet_leases) == {"s2"}


async def test_the_worker_heartbeat_reasserts_its_sessions_with_their_tenants():
    from stt.streaming.admission import heartbeat_session_admission

    fleet = MagicMock()
    fleet.heartbeat = AsyncMock(return_value=1)
    mgr = _admission_manager(fakeredis.FakeAsyncRedis())
    mgr._fleet_admission = fleet
    mgr._sessions = {"live": SimpleNamespace(tenant_id="tenant-a")}
    mgr._fleet_leases = {"creating": "tenant-b"}

    await heartbeat_session_admission(mgr, started_at=123.0)

    kwargs = fleet.heartbeat.await_args.kwargs
    assert kwargs["sessions"] == {"live": "tenant-a", "creating": "tenant-b"}
    assert (kwargs["worker_id"], kwargs["worker_capacity"], kwargs["lease_ttl_s"]) == (
        "test-worker",
        10,
        30,
    )
    assert kwargs["started_at"] == 123.0
