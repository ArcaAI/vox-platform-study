"""TASK-1166 L3 — STT's attempt rows name the agent each engine chain belongs to.

The spec carries ``agent.slug`` per chain, so a fallback-agent leg names the fallback agent, not the
primary. A slug the row's pattern would refuse costs that column, never the row.
"""

from __future__ import annotations

from unittest.mock import AsyncMock

import pytest
from hope_obs.inference_attempt import InferenceAttempt

from stt.core import inference_attempts
from stt.pipeline.attempt_legs import leg_of
from stt.pipeline.spec import bundle_from_resolved
from stt.streaming.attempt_ledger import SessionAttemptLedger
from tests.helpers.resolved_spec import FALLBACK_KEY, PRIMARY_KEY, resolved_spec
from tests.unit.test_task1150_inference_attempts import (
    TENANT,
    _counters,
    _run_job,
)
from tests.unit.test_transcribe_file_fallback_task567 import _make_result


@pytest.fixture
def rows(monkeypatch: pytest.MonkeyPatch) -> list[InferenceAttempt]:
    captured: list[InferenceAttempt] = []
    monkeypatch.setattr(inference_attempts, "record_attempt", captured.append)
    return captured


def _spec(primary_slug: str, fallback_slug: str) -> dict:
    spec = resolved_spec()
    spec["agent"]["slug"] = primary_slug
    spec["fallback"]["chain"][0]["agent"]["slug"] = fallback_slug
    if spec["fallback"].get("spec"):
        spec["fallback"]["spec"]["agent"]["slug"] = fallback_slug
    return spec


class TestLegAgent:
    def test_each_leg_names_its_own_chain_agent(self) -> None:
        bundle = bundle_from_resolved(_spec("scribe-asr", "backup-asr"))

        assert leg_of(bundle, PRIMARY_KEY, None).fields()["agent_slug"] == "scribe-asr"
        assert leg_of(bundle, FALLBACK_KEY, None).fields()["agent_slug"] == "backup-asr"

    def test_a_slug_that_is_not_a_token_is_dropped(self) -> None:
        bundle = bundle_from_resolved(_spec("bad slug", "backup-asr"))

        assert leg_of(bundle, PRIMARY_KEY, None).fields()["agent_slug"] is None


class TestRowsCarryIt:
    async def test_a_batch_row_names_the_agent(self, rows: list[InferenceAttempt]) -> None:
        batch = AsyncMock()
        batch.transcribe = AsyncMock(return_value=_make_result())
        await _run_job(batch)

        expected = resolved_spec()["agent"]["slug"]
        assert [row.agent_slug for row in rows] == [expected]

    def test_a_streaming_row_names_the_agent(self, rows: list[InferenceAttempt]) -> None:
        leg = leg_of(bundle_from_resolved(_spec("scribe-asr", "backup-asr")), PRIMARY_KEY, None)
        ledger = SessionAttemptLedger(tenant_id=TENANT, session_id="sess-1", local_device="cpu")
        ledger.open_leg(leg, _counters())
        ledger.close("closed", _counters(seconds=1.0))

        assert rows[0].agent_slug == "scribe-asr"
