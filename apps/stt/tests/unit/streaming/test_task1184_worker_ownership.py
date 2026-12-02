"""TASK-1184 W3 (§5.5) — STT worker ownership of streaming sessions.

Three gaps, reproduced here before the fix:

* **G-1 — the worker id was random per start** (``stt-<uuid8>``, F-14). A restarted container
  could not recognise its own sessions: they carried the OLD id, whose heartbeat key was still
  alive for its TTL, so the start-up recovery skipped them as "another worker's" and nothing ever
  looked again. The id is now the pod name (``HOSTNAME``, which Kubernetes sets to it — the same
  source ``hope_env.service_registration.instance_id`` uses).
* **G-2 — there was no periodic orphan sweep.** ``_recover_sessions`` ran once, at start. A
  session whose worker died stayed orphaned until a worker restarted. It now runs on every
  maintenance tick (``orphanSweepIntervalS``, 10 s; W8 moved it off the heartbeat) — and
  therefore must skip the sessions this worker already serves, which the start-up-only version
  never had to.
* **G-3 — the claim was not atomic.** "Owner's heartbeat gone → set ``worker_id`` to me" is a
  read-then-write; two sweeping survivors both took the same orphan and both consumed its audio.
  A claim is now a Lua compare-and-set on a per-session lease with an epoch (fencing token).
"""

from __future__ import annotations

import asyncio
import copy
import json
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import pytest

from stt.streaming.schemas import SessionMetadata, SessionStatus
from stt.streaming.session_manager import SessionManager


def _spec() -> dict[str, Any]:
    here = Path(__file__).resolve()
    for parent in here.parents:
        candidate = parent / "tests" / "contracts" / "resolved-asr-spec.fixture.json"
        if candidate.is_file():
            fixture = json.loads(candidate.read_text(encoding="utf-8"))
            return copy.deepcopy(fixture["platformDefault"]["expected"])
    raise AssertionError("shared ResolvedAsrSpec contract fixture not found")


def _meta(session_id: str, worker_id: str) -> dict[str, str]:
    spec = _spec()
    return dict(
        SessionMetadata(
            session_id=session_id,
            tenant_id="t1",
            pipeline_id=spec["runtimeKey"],
            status=SessionStatus.ACTIVE,
            worker_id=worker_id,
            resolved_spec_json=json.dumps(spec),
        ).to_redis_dict()
    )


def _manager(
    worker_id: str, hashes: dict[str, dict[str, str]], *, alive: set[str] = frozenset()
) -> Any:
    """The `_recover_sessions` collaborators, as `test_task980_retired_backend_recovery` builds them."""
    mgr = MagicMock(spec=SessionManager)
    mgr._register_resolved_spec = SessionManager._register_resolved_spec.__get__(mgr)
    mgr._session_specs = {}
    mgr._session_language_modes = {}
    mgr._sessions = {}
    mgr._creating = set()
    mgr._redis = MagicMock()
    mgr._redis.scan = AsyncMock(return_value=(0, list(hashes)))
    mgr._redis.hgetall = AsyncMock(side_effect=lambda key: hashes[key])
    mgr._redis.exists = AsyncMock(side_effect=lambda key: 1 if key.split(":")[-1] in alive else 0)
    mgr._worker_id = worker_id
    mgr._capacity_guard = MagicMock()
    mgr._capacity_guard.try_acquire = AsyncMock(return_value=True)
    mgr._capacity_guard.release = AsyncMock()
    mgr._load_pipeline_config = AsyncMock(return_value=MagicMock())
    mgr._assemble_session_runtime = AsyncMock(return_value=MagicMock())
    mgr._register_inference_runtime = MagicMock()
    mgr._make_frame_handler = MagicMock(return_value=lambda x: None)
    mgr._make_batch_handler = MagicMock(return_value=lambda x: None)
    mgr._make_control_handler = MagicMock(return_value=lambda x: None)
    mgr._make_commit_policy = MagicMock(return_value=None)
    mgr._resolve_dual_capture = MagicMock(return_value=False)
    mgr._claim_session_lease = AsyncMock(return_value=1)
    return mgr


async def _recover(mgr: Any) -> None:
    await SessionManager._recover_sessions.__get__(mgr)()


# --------------------------------------------------------------------------------------------- G-1


async def test_g1_the_worker_id_is_the_pod_name_and_survives_a_restart(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from stt.streaming import _runtime

    monkeypatch.setenv("HOSTNAME", "hope-stt-6c9f8-x2k4q")
    ids: list[str] = []

    class _FakeManager:
        def __init__(self, *, redis: Any, profile: Any, worker_id: str) -> None:
            ids.append(worker_id)

        async def start(self) -> None:
            return None

    profile = MagicMock(max_concurrent_streams=4, asr_device="cpu")
    monkeypatch.setattr(_runtime, "SessionManager", _FakeManager)
    monkeypatch.setattr("stt.streaming.execution_profile.detect_execution_profile", lambda: profile)
    monkeypatch.setattr(
        "stt.core.runtime_limits.resolve_streaming_max_concurrent", AsyncMock(return_value=0)
    )
    monkeypatch.setattr(_runtime, "_redis_client", None)

    await _runtime._build_session_manager()
    await _runtime._build_session_manager()  # the container restarts in the same pod

    assert ids == ["stt-hope-stt-6c9f8-x2k4q", "stt-hope-stt-6c9f8-x2k4q"]


# --------------------------------------------------------------------------------------------- G-2


async def test_g2_the_maintenance_tick_sweeps_for_orphans() -> None:
    # TASK-1184 W8 (§1b) — the sweep moved OFF the heartbeat (awaited there it delayed the worker
    # key past its TTL, #61) onto its own maintenance loop, every `orphanSweepIntervalS`.
    mgr = MagicMock(spec=SessionManager)
    mgr._running = True
    mgr._orphan_sweep_interval_s = 0
    mgr._worker_id = "stt-a"
    mgr._reconcile_capacity_guard = AsyncMock()
    mgr._sweep_teardown_summaries = AsyncMock()
    mgr._maintenance_tick = SessionManager._maintenance_tick.__get__(mgr)

    async def _sweep() -> None:
        mgr._running = False

    mgr._sweep_orphaned_sessions = AsyncMock(side_effect=_sweep)
    await asyncio.wait_for(SessionManager._maintenance_loop.__get__(mgr)(), timeout=2)
    mgr._sweep_orphaned_sessions.assert_awaited_once()


async def test_g2_a_sweep_never_rebuilds_a_session_this_worker_already_serves() -> None:
    mgr = _manager("stt-a", {"stt:{s-live}:session": _meta("s-live", "stt-a")})
    mgr._sessions = {"s-live": MagicMock()}
    await _recover(mgr)
    mgr._assemble_session_runtime.assert_not_awaited()
    mgr._capacity_guard.try_acquire.assert_not_awaited()


async def test_g2_a_sweep_takes_over_a_session_whose_worker_is_gone() -> None:
    mgr = _manager("stt-b", {"stt:{s-orphan}:session": _meta("s-orphan", "stt-dead")}, alive=set())
    await _recover(mgr)
    mgr._assemble_session_runtime.assert_awaited_once()


async def test_g2_a_sweep_leaves_a_live_peer_alone() -> None:
    mgr = _manager("stt-b", {"stt:{s-peer}:session": _meta("s-peer", "stt-a")}, alive={"stt-a"})
    await _recover(mgr)
    mgr._assemble_session_runtime.assert_not_awaited()


# --------------------------------------------------------------------------------------------- G-3


async def test_g3_a_session_is_rebuilt_only_by_the_worker_that_wins_the_atomic_claim() -> None:
    hashes = {"stt:{s-orphan}:session": _meta("s-orphan", "stt-dead")}
    winner = _manager("stt-b", hashes)
    loser = _manager("stt-c", hashes)
    winner._claim_session_lease = AsyncMock(return_value=7)
    loser._claim_session_lease = AsyncMock(return_value=None)

    await asyncio.gather(_recover(winner), _recover(loser))

    winner._assemble_session_runtime.assert_awaited_once()
    loser._assemble_session_runtime.assert_not_awaited()
    loser._capacity_guard.try_acquire.assert_not_awaited()
    winner._claim_session_lease.assert_awaited_once_with("s-orphan")
