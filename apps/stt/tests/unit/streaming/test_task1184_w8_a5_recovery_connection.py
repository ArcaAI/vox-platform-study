"""TASK-1184 W8 lane A5 (lab caveat #71) — a recovered vLLM session finds its connection.

After an STT pod restart, every vLLM session failed recovery with "vllm connection not configured".
The connection entry reaches the loader ONLY as the create request's ``provider_overrides``,
held in memory (``session_manager.py`` ``_provider_overrides``) and never passed to the
recovery assembly: a process that did not create the session has no entry, whenever it runs.
The fix keeps the NON-SECRET part of a self-hosted vLLM entry (where to call, never a key) in
the session hash, and recovery rebuilds with it.

* A5-1 — the creator persists the vLLM entry (allow-listed fields only, no other provider's).
* A5-2 — recovery rebuilds with that entry, and the rebuilt session keeps it for its switches.
* A5-3 — a recovery that fails on its configuration leaves the session recoverable (lease
  released, hash intact, nothing finalized), and a later sweep with the entry succeeds.
* A5-4 — a hash with no entry (a session created before this fix) fails as today.
"""

from __future__ import annotations

import copy
import json
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import fakeredis
from test_task1184_w8_session_ownership import _hash, _manager, _recover, _recovery_manager

from stt.streaming import session_manager as sm
from stt.streaming.redis_streams import session_meta_key
from stt.streaming.schemas import SessionStatus
from stt.streaming.session_manager import SessionManager
from stt.streaming.worker_lease import lease_key

VLLM_ENTRY = {
    "base_url": "http://vllm.stt.svc:8867",
    "max_concurrent": 8,
    "timeout_s": 30,
    "reserved_for_finals": 2,
}


def _vllm_spec() -> dict[str, Any]:
    for parent in Path(__file__).resolve().parents:
        candidate = parent / "tests" / "contracts" / "resolved-asr-spec.fixture.json"
        if candidate.is_file():
            fixture = json.loads(candidate.read_text(encoding="utf-8"))
            spec = copy.deepcopy(fixture["vllmServingFacts"]["expected"])
            spec["models"]["asr"].update(libraryName="vllm", provider="vllm")
            return spec
    raise AssertionError("shared ResolvedAsrSpec contract fixture not found")


async def _create_vllm(mgr: Any, overrides: dict[str, Any]) -> None:
    with (
        patch("stt.streaming.session_manager.StreamSession") as session_cls,
        patch("stt.streaming.session_manager.IngestionConsumer") as consumer_cls,
        patch("stt.streaming.session_manager.ControlListener") as listener_cls,
    ):
        session_cls.return_value.force_persist = AsyncMock()
        consumer_cls.return_value.start = AsyncMock()
        listener_cls.return_value.start = AsyncMock()
        await SessionManager.create_session(
            mgr,
            session_id="s1",
            tenant_id="t1",
            resolved_spec=_vllm_spec(),
            provider_overrides=overrides,
        )


async def test_a5_1_the_creator_keeps_the_non_secret_vllm_entry() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    mgr = _manager(redis)

    await _create_vllm(
        mgr,
        {
            "vllm": {**VLLM_ENTRY, "api_key": "must-not-persist"},
            "azure-speech": {"api_key": "a-tenant-key", "region": "x"},
        },
    )

    raw = await redis.hget(session_meta_key("s1"), "selfhosted_connections")
    assert raw is not None
    assert json.loads(raw) == {"vllm": VLLM_ENTRY}
    assert "a-tenant-key" not in raw and "must-not-persist" not in raw


def _vllm_hash(**extra: str) -> dict[str, str]:
    data = _hash("s-o", "w-dead", resolved_spec_json=json.dumps(_vllm_spec()))
    data.update(extra)
    return data


async def test_a5_2_recovery_rebuilds_with_the_persisted_vllm_entry() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    await redis.hset(
        session_meta_key("s-o"),
        mapping=_vllm_hash(selfhosted_connections=json.dumps({"vllm": VLLM_ENTRY})),
    )
    mgr = _recovery_manager(redis)
    mgr._provider_overrides = {}

    await _recover(mgr)

    kwargs = mgr._assemble_session_runtime.await_args.kwargs
    assert kwargs["provider_overrides"] == {"vllm": VLLM_ENTRY}
    assert mgr._provider_overrides["s-o"] == {"vllm": VLLM_ENTRY}  # engine switches read it


async def test_a5_3_a_configuration_failure_leaves_the_session_recoverable() -> None:
    from stt.core.exceptions import ModelLoadError

    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    await redis.hset(session_meta_key("s-o"), mapping=_vllm_hash())
    mgr = _recovery_manager(redis)
    mgr._provider_overrides = {}

    # `remove_session`'s Redis side of a recovery failure: it gives the lease back and writes
    # nothing to the session hash (the rest of it is in-process cleanup).
    async def _remove(session_id: str, **_k: Any) -> None:
        await SessionManager._release_session_lease(mgr, session_id)

    mgr.remove_session = AsyncMock(side_effect=_remove)
    mgr._finalize_session = AsyncMock()
    mgr._assemble_session_runtime = AsyncMock(
        side_effect=ModelLoadError("vllm connection not configured")
    )

    await _recover(mgr)

    assert await redis.get(lease_key("s-o")) is None  # released: a later sweep may claim it
    stored = await redis.hgetall(session_meta_key("s-o"))
    assert stored["status"] == SessionStatus.ACTIVE.value
    assert stored["worker_id"] == "w-dead"
    mgr._finalize_session.assert_not_awaited()
    assert "s-o" not in mgr._sessions

    # The entry is there on a later sweep (written by the creator): the session comes back.
    # W8 A6 — "later" = once the failure's back-off has run out (no claim per sweep before it).
    await redis.hset(
        session_meta_key("s-o"), "selfhosted_connections", json.dumps({"vllm": VLLM_ENTRY})
    )
    mgr._assemble_session_runtime = AsyncMock(return_value=MagicMock(target_sr=16000))
    next_at = int(await redis.hget(session_meta_key("s-o"), "recovery_next_at"))
    with patch.object(sm, "_now_ms", lambda: next_at + 1):
        await _recover(mgr)
    assert "s-o" in mgr._sessions


async def test_a5_4_a_hash_with_no_entry_rebuilds_without_one_as_today() -> None:
    redis = fakeredis.FakeAsyncRedis(decode_responses=True)
    await redis.hset(session_meta_key("s-o"), mapping=_vllm_hash())
    mgr = _recovery_manager(redis)
    mgr._provider_overrides = {}

    await _recover(mgr)

    assert not mgr._assemble_session_runtime.await_args.kwargs.get("provider_overrides")
    assert "s-o" not in mgr._provider_overrides


def test_a5_only_allow_listed_fields_of_a_vllm_chain_are_kept() -> None:
    bundle = MagicMock()
    bundle.model_configs = {
        "w": MagicMock(library_name="vllm", connection_key="vllm-pool-b"),
        "c": MagicMock(library_name="azure-speech", connection_key="azure-speech"),
    }
    mgr = MagicMock(spec=SessionManager)
    mgr._session_specs = {"s1": bundle}

    kept = sm._self_hosted_entries(
        mgr,
        "s1",
        {
            "vllm-pool-b": {**VLLM_ENTRY, "api_key": "x", "headers": {"a": "b"}},
            "azure-speech": {"api_key": "k"},
        },
    )

    assert kept == {"vllm-pool-b": VLLM_ENTRY}
