"""TASK-1169 AC-2, AC-3, AC-4 — the durable lane names a run-out caused by "platform defaults off".

When the gateway's ``textFallback`` carries ``platformDefaultsOff: true`` (TASK-1168: the tenant's
switch left the platform default out of the chain), a walk that runs out fails as
``ApplicationError(type="PlatformDefaultsOff")`` instead of the bare ``TextServiceError`` /
``NotePlanCallFailed``. Retryability is what the generic path would have used (OD-3); the
budget stop, a guardrail block, an empty or truncated note keep their own outcome. Without the
flag everything is exactly as before (AC-8, the existing suites).
"""

from __future__ import annotations

from typing import Any

import pytest
from structlog.testing import capture_logs
from temporalio.exceptions import ApplicationError

from harness.services.text_client import TextGuardrailBlocked
from harness.temporal import activities
from harness.tests.unit.note_plan import test_executor_followups_task1045 as followups
from harness.tests.unit.temporal import test_generate_text_fallback_task876 as _task876
from harness.tests.unit.temporal.test_generate_text_fallback_task876 import (
    _TENANT,
    _block,
    _input,
    _Text,
)

# The two pytest fixtures, re-bound by assignment so pytest collects them here and the test
# parameters that receive them are not read as redefining an unused import (ruff F811).
env = _task876.env
wired = _task876.wired

_PDO = "PLATFORM_DEFAULTS_OFF"


def _flagged(**over: Any) -> dict[str, Any]:
    return {**_block(**over), "platformDefaultsOff": True}


def _pdo_events(events: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [e for e in events if e["event"] == "harness.platform_defaults_off"]


class TestGenerateRunOut:
    @pytest.mark.asyncio
    async def test_every_candidate_failing_raises_platform_defaults_off(
        self, env, wired, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        text = wired(_Text(failing={"azure-openai", "lm-studio"}))
        flushed: list[Any] = []

        async def _flush(_settings: Any, _trajectory: Any, failed: list[Any]) -> None:
            flushed.extend(failed)

        monkeypatch.setattr(activities, "_flush_failed_attempts", _flush)

        with capture_logs() as events, pytest.raises(ApplicationError) as excinfo:
            await env.run(activities.generate, _input(text_fallback=_flagged()))

        assert excinfo.value.type == "PlatformDefaultsOff"
        assert _PDO in str(excinfo.value)
        assert excinfo.value.non_retryable is False
        assert len(text.calls) == 2
        # The failed attempts are still flushed first.
        assert len(flushed) == 2
        [logged] = _pdo_events(events)
        assert logged["tenant_id"] == _TENANT
        assert logged["task_key"] == "text.generation"
        assert logged["reason"] == "platform-defaults-off"

    @pytest.mark.asyncio
    async def test_an_after_send_loss_stays_non_retryable(self, env, wired) -> None:
        wired(_Text(failing={"azure-openai", "lm-studio"}, after_send=True))

        with pytest.raises(ApplicationError) as excinfo:
            await env.run(activities.generate, _input(text_fallback=_flagged()))

        assert excinfo.value.type == "PlatformDefaultsOff"
        assert excinfo.value.non_retryable is True

    @pytest.mark.asyncio
    async def test_a_spent_budget_keeps_text_budget_exhausted(
        self, env, wired, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        wired(_Text(failing={"azure-openai"}))

        class _Spent:
            @classmethod
            def for_activity(cls, _per_call: float) -> _Spent:
                return cls()

            @property
            def remaining_seconds(self) -> float:
                return 0.0

            def allows_another(self) -> bool:
                return False

        monkeypatch.setattr(activities, "ActivityBudget", _Spent)

        with pytest.raises(ApplicationError) as excinfo:
            await env.run(activities.generate, _input(text_fallback=_flagged()))

        assert excinfo.value.type == "TextBudgetExhausted"

    @pytest.mark.asyncio
    async def test_a_served_call_is_untouched_by_the_flag(self, env, wired) -> None:
        text = wired(_Text(failing={"azure-openai"}))

        result = await env.run(activities.generate, _input(text_fallback=_flagged()))

        assert result.content == "DRAFT"
        assert [c["provider"] for c in text.calls] == ["azure-openai", "lm-studio"]


class TestGenerateWithNoProvider:
    """AC-3 — the resolve-time empty chain: the policy read answered no model at all. TEXT must
    never be asked to pick its own default here."""

    @pytest.mark.asyncio
    async def test_no_provider_fails_non_retryably_without_calling_text(self, env, wired) -> None:
        text = wired(_Text(failing=set()))

        with capture_logs() as events, pytest.raises(ApplicationError) as excinfo:
            await env.run(
                activities.generate,
                _input(provider=None, model=None, text_fallback=_flagged(chain=[])),
            )

        assert excinfo.value.type == "PlatformDefaultsOff"
        assert excinfo.value.non_retryable is True
        assert _PDO in str(excinfo.value)
        assert text.calls == []
        assert _pdo_events(events)

    @pytest.mark.asyncio
    async def test_without_the_flag_no_provider_still_reaches_text(self, env, wired) -> None:
        text = wired(_Text(failing=set()))

        await env.run(
            activities.generate,
            _input(provider=None, model=None, text_fallback=_block(chain=[])),
        )

        assert len(text.calls) == 1


_PLAN_PDO = {"autoSwitch": True, "chain": [], "platformDefaultsOff": True}


class _BlockedText(followups._Text):
    async def generate(self, **kwargs: Any):  # type: ignore[override]
        self.calls.append(kwargs)
        raise TextGuardrailBlocked(
            kind="blocked",
            status_code=422,
            notice=None,
            evaluation_ids=["ev-1"],
            error_code="CONTENT_BLOCKED",
        )


class _LostText(followups._Text):
    async def generate(self, **kwargs: Any):  # type: ignore[override]
        from harness.services.text_client import TextServiceError

        self.calls.append(kwargs)
        raise TextServiceError("lost", after_send=True)


async def _run_plan(monkeypatch: pytest.MonkeyPatch, text: Any, text_fallback: Any):
    raw = followups._raw()
    followups._wire(monkeypatch, raw=raw, text=text, cap=followups._CapTraj())
    return await followups._env().run(
        followups.activities.execute_note_plan, followups._input(raw, text_fallback)
    )


def _all_down() -> set[str]:
    raw = followups._raw()
    return {raw["model"]["provider"], "lmstudio", "lm-studio"}


class TestNotePlanRunOut:
    async def test_provider_failures_raise_platform_defaults_off(self, monkeypatch) -> None:
        with capture_logs() as events, pytest.raises(ApplicationError) as excinfo:
            await _run_plan(monkeypatch, followups._Text(down=_all_down()), _PLAN_PDO)

        assert excinfo.value.type == "PlatformDefaultsOff"
        assert _PDO in str(excinfo.value)
        assert excinfo.value.non_retryable is False
        [logged] = _pdo_events(events)
        assert logged["task_key"] == "text.generation"
        assert logged["reason"] == "platform-defaults-off"

    async def test_after_send_still_makes_it_non_retryable(self, monkeypatch) -> None:
        with pytest.raises(ApplicationError) as excinfo:
            await _run_plan(monkeypatch, _LostText(down=set()), _PLAN_PDO)

        assert excinfo.value.type == "PlatformDefaultsOff"
        assert excinfo.value.non_retryable is True

    async def test_a_guardrail_block_keeps_its_own_type(self, monkeypatch) -> None:
        with pytest.raises(ApplicationError) as excinfo:
            await _run_plan(monkeypatch, _BlockedText(down=set()), _PLAN_PDO)

        assert excinfo.value.type == "GuardrailBlocked"

    async def test_without_the_flag_the_type_is_unchanged(self, monkeypatch) -> None:
        with pytest.raises(ApplicationError) as excinfo:
            await _run_plan(
                monkeypatch, followups._Text(down=_all_down()), {"autoSwitch": True, "chain": []}
            )

        assert excinfo.value.type == "NotePlanCallFailed"
