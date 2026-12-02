"""TASK-1184 W5b (OD-6, Q-3) — apps/stt builds exactly the STT session keys of the shared fixture
``tests/contracts/redis-wire-keys.fixture.json``; the gateway half is
``tests/contracts/redis-wire-keys.contract.test.ts``. A wire key changes on both sides or not at all.
"""

from __future__ import annotations

import json
from pathlib import Path

from stt.core.effective_config import CONFIG_INVALIDATION_CHANNEL
from stt.streaming import redis_streams as rs

_FIXTURE = json.loads(
    (
        Path(__file__).resolve().parents[5] / "tests/contracts/redis-wire-keys.fixture.json"
    ).read_text(encoding="utf-8")
)
_BUILDERS = {
    "audio": rs.audio_stream_key,
    "result": rs.result_stream_key,
    "control": rs.control_stream_key,
    "session": rs.session_meta_key,
}


def test_tagged_keys_match_the_fixture() -> None:
    for kind, build in _BUILDERS.items():
        assert build("s-1") == _FIXTURE["sttSession"]["tagged"][kind].replace("<sid>", "s-1")


def test_legacy_keys_match_the_fixture() -> None:
    rs.use_legacy_session_keys("s-1")
    try:
        for kind, build in _BUILDERS.items():
            assert build("s-1") == _FIXTURE["sttSession"]["legacy"][kind].replace("<sid>", "s-1")
    finally:
        rs.forget_session_keys("s-1")


def test_worker_ownership_keys_match_the_fixture() -> None:
    """TASK-1184 W8 (C-W8-1, C-W8-4) — the lease the gateway reads to find a session's owner."""
    from stt.streaming.worker_lease import epoch_key, lease_key

    keys = _FIXTURE["sttWorkerOwnership"]
    assert lease_key("s-1") == keys["lease"].replace("<sid>", "s-1")
    assert epoch_key("s-1") == keys["epoch"].replace("<sid>", "s-1")
    assert rs.worker_key("w-1") == keys["worker"].replace("<wid>", "w-1")


def test_admission_keys_match_the_fixture() -> None:
    """TASK-1184 W8 (C-W8-2) — the five script keys plus `:addrs`, one `{stt:admission}` slot."""
    from stt.streaming.fleet_admission import ADMISSION_KEYS, admission_addrs_key

    keys = _FIXTURE["sttAdmission"]
    assert list(ADMISSION_KEYS) == [
        keys[name] for name in ("leases", "owners", "tenants", "workers", "capacity")
    ]
    assert admission_addrs_key() == keys["addrs"]


def test_the_open_session_index_matches_the_fixture() -> None:
    """TASK-1184 W8 A7 (#77) — the recovery sweep's index, in the same `{stt:admission}` slot."""
    from stt.streaming.fleet_admission import ADMISSION_KEYS, admission_open_key

    assert admission_open_key() == _FIXTURE["sttAdmission"]["open"]
    assert admission_open_key().split(":")[0] == ADMISSION_KEYS[0].split(":")[0]


def test_scan_patterns_and_config_channel_match_the_fixture() -> None:
    assert list(rs.SESSION_META_SCAN_PATTERNS) == _FIXTURE["sttSession"]["sessionScanPatterns"]
    assert CONFIG_INVALIDATION_CHANNEL == _FIXTURE["configInvalidateChannel"]["channel"]
