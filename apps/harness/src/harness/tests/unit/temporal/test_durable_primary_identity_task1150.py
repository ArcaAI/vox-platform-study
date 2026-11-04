"""TASK-1150 — a by-name or snapshotted primary keeps its connection identity, and the note-plan
lanes obey the retry policy.

The durable lanes resolve the primary by provider NAME. Dropping the row's identity on that path
refused an approved private host, shared one breaker across connections, and spent the default
account when the agent is bound to a sibling.
"""

from __future__ import annotations

from typing import Any

import pytest

from harness.core.provider_credentials import (
    CredentialOutcome,
    ProviderCredential,
    to_provider_overrides,
)
from harness.services.note_plan.fallback import PlanAttempt, walk_attempts
from harness.services.note_plan.executor import NoteCallAttemptsLost, NoteCallRequest
from harness.services.note_plan.models import NotePlanV1
from harness.services.text_client import TextServiceError
from harness.temporal import activities
from harness.temporal.interpreter.nodes._text_fallback import (
    declared_primary,
    read_text_fallback,
)
from harness.tests.unit.note_plan.test_executor_task1045 import (
    GROUPS,
    _answer,
    _Api,
    _CapTraj,
    _env,
    _input,
    _raw,
    _Text,
    _wire,
)
from harness.tests.unit.temporal.test_chain_retry_task1150 import (
    _block,
    _candidate,
)
from harness.tests.unit.temporal.test_chain_retry_task1150 import (
    _input as _generate_input,
)
from harness.tests.unit.temporal.test_chain_retry_task1150 import (
    _Text as _ChainText,
)


class TestTheByNameFold:
    def test_the_connection_identity_reaches_the_envelope(self) -> None:
        credential = ProviderCredential.from_payload(
            {
                "outcome": "resolved",
                "apiKey": "k",
                "baseUrl": "https://own.example/v1",
                "funding": "tenant",
                "extras": {
                    "connection_id": "conn-1",
                    "connection_slug": "gpu-box",
                    "egress_allowed_private_hosts": "own.example",
                    "max_concurrent": 4,
                    "collection": "not-for-text",
                },
            }
        )
        entry = to_provider_overrides(credential, "openai-compatible")["openai-compatible"]
        assert entry["connection_id"] == "conn-1"
        assert entry["connection_slug"] == "gpu-box"
        assert entry["egress_allowed_private_hosts"] == "own.example"
        assert entry["max_concurrent"] == 4
        # Only the named identity: another extra is not part of a text override.
        assert "collection" not in entry

    def test_a_row_without_identity_keeps_the_old_wire_shape(self) -> None:
        credential = ProviderCredential(outcome=CredentialOutcome.RESOLVED)
        assert to_provider_overrides(credential, "lm-studio") == {"lm-studio": {"api_key": ""}}


_SIBLING = {"api_key": "sibling", "connection_id": "conn-2", "base_url": "https://b.example/v1"}


def _primary(provider: str = "openai-compatible", model: str = "m") -> dict[str, Any]:
    return _candidate(
        "primary",
        provider,
        "SELF_HOSTED",
        model=model,
        providerOverride=_SIBLING,
    )


class TestTheDeclaredPrimary:
    def test_read_when_it_names_the_call(self) -> None:
        block = read_text_fallback({"textFallback": _block(primary=_primary())})
        found = declared_primary(block, "openai-compatible", "m")
        assert found is not None and found.provider_override == _SIBLING

    def test_ignored_when_it_names_another_model(self) -> None:
        # The policy overlay chose something else: that account is not this call's.
        block = read_text_fallback({"textFallback": _block(primary=_primary())})
        assert declared_primary(block, "openai-compatible", "other") is None

    def test_a_malformed_one_never_costs_the_chain(self) -> None:
        block = read_text_fallback({"textFallback": _block(primary={"nonsense": True})})
        assert block.primary is None and len(block.chain) == 2


class TestTheDurableGenerateLane:
    @pytest.mark.asyncio
    async def test_the_primary_spends_its_own_connection(self, monkeypatch: Any) -> None:
        from harness.tests.unit.temporal import test_chain_retry_task1150 as chain

        text = _ChainText(set())
        monkeypatch.setattr(activities, "_text_client", lambda _s: text)
        monkeypatch.setattr(activities, "_trajectory_api_client", lambda _s: chain._Traj())
        block = _block(primary=_primary("openai-compatible", "tenant-llm"))
        payload = _generate_input(text_fallback=block)
        await _env().run(activities.generate, payload)
        first = text.calls[0]
        assert first["provider_override"] == _SIBLING
        assert first["provider_locality"] == {"openai-compatible": "local"}


def _plan_run(monkeypatch: Any, block: dict[str, Any] | None) -> tuple[_Text, Any, NotePlanV1]:
    raw = _raw(GROUPS)
    plan = NotePlanV1.model_validate(raw)
    text = _Text(
        script={
            plan.calls[0].directive: [_answer(["subjective", "objective"])],
            plan.calls[1].directive: [_answer(["assessment", "plan"])],
        }
    )
    _wire(monkeypatch, api=_Api(raw), text=text, cap=_CapTraj())
    return text, _input(raw).model_copy(update={"text_fallback": block}), plan


class TestTheNotePlanActivity:
    @pytest.mark.asyncio
    async def test_every_call_states_the_retry_policy(self, monkeypatch: Any) -> None:
        text, payload, _plan = _plan_run(monkeypatch, _block())
        await _env().run(activities.execute_note_plan, payload)
        assert text.calls
        assert all(
            call["retry_config"] == {"max_retries": 3, "total_budget_ms": 600000}
            for call in text.calls
        )

    @pytest.mark.asyncio
    async def test_a_self_hosted_primary_is_stamped_local(self, monkeypatch: Any) -> None:
        raw = _raw(GROUPS)
        model = NotePlanV1.model_validate(raw).model
        block = _block(primary=_primary(model.provider, model.wire_model_id))
        text, payload, _plan = _plan_run(monkeypatch, block)
        await _env().run(activities.execute_note_plan, payload)
        assert all(
            call["provider_locality"] == {model.provider: "local"} for call in text.calls
        )
        assert all(call["provider_override"] == _SIBLING for call in text.calls)


def _request() -> NoteCallRequest:
    return NoteCallRequest(
        call_id="c1", call_index=1, section_keys=("a",), system=None, user="u", max_tokens=10
    )


class TestTheWalkBudget:
    @pytest.mark.asyncio
    async def test_a_spent_chain_budget_starts_no_new_attempt(self) -> None:
        tried: list[str] = []

        async def call(_request: Any, attempt: PlanAttempt, _index: int) -> Any:
            tried.append(attempt.provider)
            raise TextServiceError("down")

        generate = walk_attempts(
            [PlanAttempt("a", "m"), PlanAttempt("b", "m")],
            call,
            allows_another=lambda: True,
            chain_allows=lambda _started: False,
        )
        with pytest.raises(NoteCallAttemptsLost):
            await generate(_request())
        assert tried == ["a"]

    @pytest.mark.asyncio
    async def test_the_clock_is_each_calls_own(self) -> None:
        seen: list[float] = []

        async def call(_request: Any, _attempt: PlanAttempt, _index: int) -> Any:
            raise TextServiceError("down")

        def allows(started: float) -> bool:
            seen.append(started)
            return False

        generate = walk_attempts(
            [PlanAttempt("a", "m"), PlanAttempt("b", "m")],
            call,
            allows_another=lambda: True,
            chain_allows=allows,
        )
        for _ in range(2):
            with pytest.raises(NoteCallAttemptsLost):
                await generate(_request())
        assert len(seen) == 2 and seen[1] > seen[0]
