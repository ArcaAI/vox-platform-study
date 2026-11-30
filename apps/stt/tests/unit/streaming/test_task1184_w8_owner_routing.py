"""TASK-1184 W8 (C-W8-3, plan test 8) — the STT half of owner routing.

* The gateway marks a call it routed to the session's lease holder with ``X-Hope-Owner-Routed: 1``.
  A worker that does not hold the session answers **421** ``{code: STT_SESSION_NOT_OWNED,
  ownerWorkerId}`` — ONLY when the header is present; an unmarked call keeps its legacy answer.
* A retried create for a session another worker holds answers **409** ``{code: STT_SESSION_OWNED,
  ownerWorkerId}``.
* The DELETE claims the teardown stash from Redis, so it answers 200 on any pod.
"""

from __future__ import annotations

from unittest.mock import AsyncMock, MagicMock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from stt.streaming._runtime import clear_runtime, set_session_manager
from stt.streaming.api.routes import router
from stt.streaming.worker_lease import SessionOwnedError
from tests.helpers.resolved_spec import resolved_spec

ROUTED = {"X-Hope-Owner-Routed": "1"}


@pytest.fixture
def client():
    clear_runtime()
    mgr = AsyncMock()
    mgr.worker_id = "w-here"
    mgr.get_session = MagicMock(return_value=None)
    mgr.get_switch_controller = MagicMock(return_value=None)
    mgr.get_voice_profile_seeded = MagicMock(return_value=False)
    mgr.get_language_resolution = MagicMock(return_value=None)
    mgr.claim_teardown_summary = MagicMock(return_value=None)
    mgr.claim_teardown_summary_shared = AsyncMock(return_value=None)
    mgr.session_owner = AsyncMock(return_value="w-owner")
    mgr.request_switch = AsyncMock(side_effect=KeyError("s1"))
    set_session_manager(mgr)
    app = FastAPI()
    app.include_router(router)
    yield TestClient(app), mgr
    clear_runtime()


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("get", "/internal/streaming/sessions/s1"),
        ("delete", "/internal/streaming/sessions/s1"),
        ("post", "/internal/streaming/sessions/s1/switch"),
        ("post", "/internal/streaming/sessions/s1/end"),
    ],
)
def test_8_a_non_owner_answers_421_only_when_the_call_is_owner_routed(client, method, path):
    http, _mgr = client

    routed = getattr(http, method)(path, headers=ROUTED)
    legacy = getattr(http, method)(path)

    assert routed.status_code == 421
    body = routed.json()
    assert body["code"] == "STT_SESSION_NOT_OWNED"
    assert body["ownerWorkerId"] == "w-owner"
    assert legacy.status_code in (204, 404)


def test_8_no_421_when_nobody_or_this_worker_holds_the_lease(client):
    http, mgr = client
    mgr.session_owner = AsyncMock(return_value=None)
    assert http.get("/internal/streaming/sessions/s1", headers=ROUTED).status_code == 404
    mgr.session_owner = AsyncMock(return_value="w-here")
    assert http.get("/internal/streaming/sessions/s1", headers=ROUTED).status_code == 404


def test_the_delete_answers_the_stash_from_redis_on_any_pod(client):
    http, mgr = client
    summary = {
        "session_id": "s1",
        "tenant_id": "t1",
        "pipeline_id": "p1",
        "closed_at": "2026-11-21T00:00:00",
        "audio_seconds": 12.0,
        "session_seconds": 12.5,
    }
    mgr.claim_teardown_summary_shared = AsyncMock(return_value=summary)

    resp = http.delete("/internal/streaming/sessions/s1", headers=ROUTED)

    assert resp.status_code == 200
    assert resp.json()["session_id"] == "s1"


def test_a_duplicate_create_answers_409_session_owned(client):
    http, mgr = client
    mgr.create_session = AsyncMock(side_effect=SessionOwnedError("s1", "w-owner"))

    resp = http.post(
        "/internal/streaming/sessions",
        json={"session_id": "s1", "tenant_id": "t1", "resolved_spec": resolved_spec()},
        headers=ROUTED,
    )

    assert resp.status_code == 409
    body = resp.json()
    assert (body["code"], body["ownerWorkerId"]) == ("STT_SESSION_OWNED", "w-owner")


@pytest.mark.parametrize(("headers", "routed"), [(ROUTED, True), ({}, False)])
def test_w8_a2_f6_the_create_tells_the_manager_whether_it_was_owner_routed(client, headers, routed):
    # C-W8-3: only an owner-routed create may be answered 409; an unmarked one gets the legacy
    # answer, so the manager must know which it is.
    http, mgr = client
    mgr.create_session = AsyncMock(side_effect=SessionOwnedError("s1", "w-owner"))

    http.post(
        "/internal/streaming/sessions",
        json={"session_id": "s1", "tenant_id": "t1", "resolved_spec": resolved_spec()},
        headers=headers,
    )

    assert mgr.create_session.await_args.kwargs["owner_routed"] is routed
