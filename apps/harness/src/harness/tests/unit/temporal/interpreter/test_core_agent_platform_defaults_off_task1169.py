"""TASK-1169 AC-5, AC-6, AC-7 — ``core.agent`` degrades with ``platform_defaults_off``.

Three paths name the cause instead of a generic failure when the platform default was left out
by the tenant's switch (TASK-1168):

* the single-call walk runs out (``text_generate_failed`` before);
* the note-plan finalizer's calls fail on their providers (``note_plan_call_failed`` before);
* the gateway refuses the resolve or the speech synthesis with a 503 whose body names
  ``PLATFORM_DEFAULTS_OFF`` (``agent_unresolvable`` / a bare synthesis error before).

The budget stop, a guardrail hold, an empty or truncated note keep their own outcome, and
without the flag nothing changes (AC-8).
"""

from __future__ import annotations

from typing import Any

import pytest

from harness.services.api_client import ApiServiceError
from harness.services.note_plan.models import NotePlanV1
from harness.temporal import activities
from harness.temporal.interpreter.nodes import core
from harness.temporal.models import TrajectoryContext
from harness.tests.unit.note_plan import test_governed_fallback_task1045 as governed
from harness.tests.unit.temporal.interpreter import test_core_agent_speech as speech
from harness.tests.unit.temporal.interpreter.test_core_agent_text_fallback_task876 import (
    _payload,
    _StubApi,
    _StubText,
    _wire,
)

_PDO = "PLATFORM_DEFAULTS_OFF"


@pytest.fixture
def recorded(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, Any]]:
    calls: list[dict[str, Any]] = []

    async def _record(*_args: Any, **kwargs: Any) -> None:
        calls.append(kwargs)

    monkeypatch.setattr(core, "record_and_flush", _record)
    return calls


def _install(monkeypatch: pytest.MonkeyPatch, api: Any, failing: set[str]) -> _StubText:
    text = _StubText(failing)
    monkeypatch.setattr(core, "_api_client", lambda _settings: api)
    monkeypatch.setattr(core, "_text_client", lambda _settings: text)
    return text


def _flagged_wire(**over: Any) -> dict[str, Any]:
    wire = _wire(**over)
    wire["textFallback"]["platformDefaultsOff"] = True
    return wire


def _codes(recorded: list[dict[str, Any]]) -> list[Any]:
    return [call.get("error_code") for call in recorded]


class TestSingleCallRunOut:
    @pytest.mark.asyncio
    async def test_every_candidate_failing_degrades_platform_defaults_off(
        self, monkeypatch, recorded
    ) -> None:
        text = _install(
            monkeypatch, _StubApi(_flagged_wire()), failing={"azure-openai", "lm-studio"}
        )

        result = await core.interpreter_core_agent(_payload())

        assert result.status == "DEGRADED"
        assert _PDO in (result.reason or "")
        assert _codes(recorded)[-1] == "platform_defaults_off"
        assert len(text.calls) == 2

    @pytest.mark.asyncio
    async def test_a_spent_budget_keeps_text_budget_exhausted(self, monkeypatch, recorded) -> None:
        _install(monkeypatch, _StubApi(_flagged_wire()), failing={"azure-openai"})
        monkeypatch.setattr(core, "chain_budget_allows", lambda *_a, **_k: False)

        result = await core.interpreter_core_agent(_payload())

        assert result.status == "DEGRADED"
        assert _codes(recorded)[-1] == "text_budget_exhausted"

    @pytest.mark.asyncio
    async def test_without_the_flag_the_code_is_unchanged(self, monkeypatch, recorded) -> None:
        _install(monkeypatch, _StubApi(_wire()), failing={"azure-openai", "lm-studio"})

        result = await core.interpreter_core_agent(_payload())

        assert result.status == "DEGRADED"
        assert _codes(recorded)[-1] == "text_generate_failed"
        assert _PDO not in (result.reason or "")


class _RefusingApi(_StubApi):
    def __init__(self, error: ApiServiceError) -> None:
        super().__init__({})
        self.error = error

    async def resolve_agent(self, **_kwargs: Any) -> dict[str, Any]:
        raise self.error


class TestResolveRefusal:
    @pytest.mark.asyncio
    async def test_a_pdo_503_degrades_platform_defaults_off(self, monkeypatch, recorded) -> None:
        error = ApiServiceError("apps/api /internal/agents/resolve failed: 503", code=_PDO)
        text = _install(monkeypatch, _RefusingApi(error), failing=set())

        result = await core.interpreter_core_agent(_payload())

        assert result.status == "DEGRADED"
        assert _codes(recorded) == ["platform_defaults_off"]
        assert _PDO in (result.reason or "")
        assert text.calls == []

    @pytest.mark.asyncio
    async def test_any_other_refusal_stays_agent_unresolvable(self, monkeypatch, recorded) -> None:
        error = ApiServiceError("apps/api /internal/agents/resolve failed: 503", code="OTHER")
        _install(monkeypatch, _RefusingApi(error), failing=set())

        result = await core.interpreter_core_agent(_payload())

        assert result.status == "DEGRADED"
        assert _codes(recorded) == ["agent_unresolvable"]


class _SpeechApi:
    def __init__(self, code: str | None) -> None:
        self.code = code

    async def synthesize_speech(self, **_kwargs: Any) -> Any:
        raise ApiServiceError("apps/api /tts/synthesize failed: 503", code=self.code)


class TestSpeechRefusal:
    @pytest.mark.asyncio
    async def test_a_pdo_503_names_the_code_on_the_step(self, monkeypatch, recorded) -> None:
        monkeypatch.setattr(core, "_api_client", lambda _s: speech._StubApi(speech._TTS_WIRE))
        monkeypatch.setattr(activities, "_api_client", lambda _s: _SpeechApi(_PDO))

        result = await core.interpreter_core_agent(speech._payload())

        assert result.status == "DEGRADED"
        assert _codes(recorded) == ["platform_defaults_off"]
        assert _PDO in (result.reason or "")

    @pytest.mark.asyncio
    async def test_any_other_failure_keeps_a_bare_error(self, monkeypatch, recorded) -> None:
        monkeypatch.setattr(core, "_api_client", lambda _s: speech._StubApi(speech._TTS_WIRE))
        monkeypatch.setattr(activities, "_api_client", lambda _s: _SpeechApi(None))

        result = await core.interpreter_core_agent(speech._payload())

        assert result.status == "DEGRADED"
        assert _codes(recorded) == [None]
        assert "synthesis failed" in (result.reason or "")


async def _run_finalizer(
    monkeypatch: pytest.MonkeyPatch, *, flagged: bool, down: set[str]
) -> tuple[Any, list[str]]:
    """``governed._run`` with the flag on the resolve answer's ``textFallback``."""
    import harness.temporal.interpreter.activities as interpreter_activities
    from harness.temporal.interpreter.models import NodeActivityInput

    raw = governed._raw(governed.GROUPS)
    raw["tenantId"] = governed._GOV_TENANT
    raw["consultationId"] = governed._GOV_CONSULTATION
    plan = NotePlanV1.model_validate(raw)
    agent = governed._governed_agent()
    agent["textFallback"] = {
        "autoSwitch": True,
        "chain": [],
        **({"platformDefaultsOff": True} if flagged else {}),
    }
    labels: list[str] = []

    class _Api(governed._Api):
        async def resolve_agent(self, **_kwargs: Any) -> dict[str, Any]:
            return agent

        async def report_progress(self, _consultation_id: str, **kwargs: Any) -> Any:
            labels.append(kwargs["label"])

    api = _Api(raw)
    monkeypatch.setattr(core, "_api_client", lambda _s: api)
    monkeypatch.setattr(core, "_text_client", lambda _s: governed._Text(plan, down=down))
    monkeypatch.setattr(activities, "_trajectory_api_client", lambda _s: governed._CapTraj())
    monkeypatch.setattr(
        interpreter_activities, "run_event_producer", lambda: governed._Producer()
    )
    ref = {"consultationId": governed._GOV_CONSULTATION, "mode": "final", "planId": raw["planId"]}
    result = await governed._env().run(
        core.interpreter_core_agent,
        NodeActivityInput(
            node_id="n_finalize",
            node_type="core.agent",
            config={
                "agentRef": {"slug": "casenote-finalization"},
                "execution": {"lane": "durable", "cadence": "onEnd"},
            },
            tenant_id=governed._GOV_TENANT,
            bound_inputs={"in": [{"text": "", "note_plan_ref": ref}]},
            run_payload={"consultationId": governed._GOV_CONSULTATION, "userId": "doctor-1"},
            run_context={
                "trigger": {"consultationId": governed._GOV_CONSULTATION},
                "vars": {},
                "nodes": {},
            },
            run_id="run-1",
            trajectory=TrajectoryContext(
                tenant_id=governed._GOV_TENANT, consultation_id=governed._GOV_CONSULTATION, seq=48
            ),
        ),
    )
    return result, labels


class TestNotePlanFinalizer:
    @pytest.mark.asyncio
    async def test_provider_failures_degrade_platform_defaults_off(self, monkeypatch) -> None:
        result, labels = await _run_finalizer(monkeypatch, flagged=True, down={"lmstudio"})

        assert result.status == "DEGRADED"
        assert "platform_defaults_off" in (result.reason or "")
        assert labels == ["Note not written (platform_defaults_off)"]

    @pytest.mark.asyncio
    async def test_without_the_flag_the_code_is_unchanged(self, monkeypatch) -> None:
        result, labels = await _run_finalizer(monkeypatch, flagged=False, down={"lmstudio"})

        assert result.status == "DEGRADED"
        assert "note_plan_call_failed" in (result.reason or "")
        assert labels == ["Note not written (note_plan_call_failed)"]
