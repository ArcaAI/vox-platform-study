"""TASK-1150 Wave 3 — the durable lane walks the whole chain under the retry policy.

The gateway resolves everything: each candidate's locality, its own credential, and the retry
settings on the block. Activity code only: the workflow sees one activity result, so nothing here
is replay-visible.
"""

from __future__ import annotations

import dataclasses
import datetime
from typing import Any

import pytest
from temporalio.exceptions import ApplicationError
from temporalio.testing import ActivityEnvironment

from harness.services.api_client import TrajectoryReportResponse
from harness.services.text_client import TextClient, TextGenerationResult, TextServiceError
from harness.temporal import activities
from harness.temporal.interpreter.nodes._text_fallback import (
    chain_budget_allows,
    read_text_fallback,
    retry_config_wire,
)
from harness.temporal.models import GenerateInput, TrajectoryContext

_TENANT = "11111111-1111-1111-1111-111111111111"
_RETRY = {"batch": {"maxRetries": 3, "totalBudgetMs": 600000}, "live": {"maxRetries": 1, "totalBudgetMs": 8000}}


def _candidate(kind: str, provider: str, deployment_kind: str, **over: Any) -> dict[str, Any]:
    return {
        "kind": kind,
        "agent": {"slug": "tenant-agent", "versionId": "v1", "versionNumber": 1, "tenantId": _TENANT, "source": "tenant"},
        "modelSlug": f"{provider}-model",
        "provider": provider,
        "model": f"{provider}-model",
        "parameters": {},
        "fundingTier": "tenant",
        "deploymentKind": deployment_kind,
        **over,
    }


def _block(**over: Any) -> dict[str, Any]:
    return {
        "autoSwitch": True,
        "chain": [
            _candidate("tenant-default", "openai", "CLOUD", providerOverride={"api_key": "own"}),
            _candidate("platform-default", "lm-studio", "SELF_HOSTED"),
        ],
        "retry": _RETRY,
        **over,
    }


class _Traj:
    def __init__(self) -> None:
        self.steps: list[Any] = []

    async def report_trajectory(self, steps: Any, *, idempotency_key: str | None = None) -> Any:
        self.steps.extend(steps)
        return TrajectoryReportResponse(accepted=len(steps))


class _Text:
    def __init__(self, failing: set[str]) -> None:
        self.failing = failing
        self.calls: list[dict[str, Any]] = []

    async def generate(self, **kwargs: Any) -> TextGenerationResult:
        self.calls.append(kwargs)
        if kwargs["provider"] in self.failing:
            raise TextServiceError("down")
        return TextGenerationResult(content="D", model=kwargs["model"], provider=kwargs["provider"], finish_reason="stop")


@pytest.fixture
def env() -> ActivityEnvironment:
    environment = ActivityEnvironment()
    environment.info = dataclasses.replace(environment.info, start_to_close_timeout=datetime.timedelta(minutes=30))
    return environment


@pytest.fixture
def wired(monkeypatch: pytest.MonkeyPatch) -> Any:
    def install(text: _Text) -> _Text:
        monkeypatch.setattr(activities, "_text_client", lambda _s: text)
        traj = _Traj()
        monkeypatch.setattr(activities, "_trajectory_api_client", lambda _s: traj)
        text.traj = traj  # type: ignore[attr-defined]
        return text

    return install


def _input(**over: Any) -> GenerateInput:
    fields: dict[str, Any] = {
        "tenant_id": _TENANT,
        "prompt": "Write the note.",
        "provider": "openai-compatible",
        "model": "tenant-llm",
        "trajectory": TrajectoryContext(tenant_id=_TENANT, consultation_id="c-1", seq=1),
        **over,
    }
    return GenerateInput(**fields)


class TestTheBlock:
    def test_keeps_the_retry_policy_and_the_new_kinds(self) -> None:
        block = read_text_fallback({"textFallback": _block()})
        assert [c.kind for c in block.chain] == ["tenant-default", "platform-default"]
        assert retry_config_wire(block) == {"max_retries": 3, "total_budget_ms": 600000}

    def test_no_retry_policy_states_nothing(self) -> None:
        assert retry_config_wire(read_text_fallback({"textFallback": _block(retry=None)})) is None
        assert retry_config_wire(None) is None

    def test_a_malformed_policy_states_nothing(self) -> None:
        assert retry_config_wire(read_text_fallback({"textFallback": _block(retry={"batch": {}})})) is None

    def test_the_chain_budget_gates_the_next_candidate(self) -> None:
        block = read_text_fallback({"textFallback": _block()})
        assert chain_budget_allows(block, started_at=100.0, now=100.0 + 599.0) is True
        assert chain_budget_allows(block, started_at=100.0, now=100.0 + 600.0) is False
        assert chain_budget_allows(None, started_at=0.0, now=1e9) is True


class TestTheWalk:
    @pytest.mark.asyncio
    async def test_walks_to_the_platform_default_in_order(self, env: Any, wired: Any) -> None:
        text = wired(_Text({"openai-compatible", "openai"}))
        await env.run(activities.generate, _input(text_fallback=_block()))
        assert [c["provider"] for c in text.calls] == ["openai-compatible", "openai", "lm-studio"]

    @pytest.mark.asyncio
    async def test_each_call_states_the_retry_policy(self, env: Any, wired: Any) -> None:
        text = wired(_Text({"openai-compatible"}))
        await env.run(activities.generate, _input(text_fallback=_block()))
        assert all(c["retry_config"] == {"max_retries": 3, "total_budget_ms": 600000} for c in text.calls)

    @pytest.mark.asyncio
    async def test_a_cloud_tier_after_a_local_primary_is_stamped_cloud(self, env: Any, wired: Any) -> None:
        """AC-17 — the stamp is per candidate, so the cloud tier is pseudonymized by apps/text."""
        text = wired(_Text({"openai-compatible", "openai"}))
        primary = _candidate("primary", "openai-compatible", "SELF_HOSTED")
        await env.run(activities.generate, _input(text_fallback=_block(chain=[_candidate("tenant-default", "openai", "CLOUD"), _candidate("platform-default", "lm-studio", "SELF_HOSTED")]), **{"provider": primary["provider"]}))
        by_provider = {c["provider"]: c["provider_locality"] for c in text.calls}
        assert by_provider["openai"] == {"openai": "cloud"}
        assert by_provider["lm-studio"] == {"lm-studio": "local"}

    @pytest.mark.asyncio
    async def test_a_candidate_spends_its_own_connection_and_says_which_it_is(self, env: Any, wired: Any) -> None:
        text = wired(_Text({"openai-compatible"}))
        await env.run(activities.generate, _input(text_fallback=_block()))
        served = text.calls[-1]
        assert served["provider_override"] == {"api_key": "own"}
        assert served["candidate_kind"] == "tenant-default"

    @pytest.mark.asyncio
    async def test_a_spent_chain_budget_stops_the_walk_non_retryably(self, env: Any, wired: Any, monkeypatch: pytest.MonkeyPatch) -> None:
        text = wired(_Text({"openai-compatible"}))
        monkeypatch.setattr(activities, "chain_budget_allows", lambda *_a, **_k: False)
        with pytest.raises(ApplicationError) as excinfo:
            await env.run(activities.generate, _input(text_fallback=_block()))
        assert excinfo.value.type == "TextBudgetExhausted"
        assert excinfo.value.non_retryable is True
        assert len(text.calls) == 1


class TestTheServedLeg:
    """AC-28 — the step that served names the task default; the ledger maps it to `leg`."""

    @staticmethod
    def _served(text: _Text) -> dict[str, Any]:
        steps = [s for s in text.traj.steps if "leg" not in (s.stats or {}) or s.stats["leg"] != "failed"]  # type: ignore[attr-defined]
        return steps[-1].stats

    @pytest.mark.asyncio
    async def test_a_tenant_default_says_so(self, env: Any, wired: Any) -> None:
        text = wired(_Text({"openai-compatible"}))
        await env.run(activities.generate, _input(text_fallback=_block()))
        assert self._served(text)["leg"] == "tenant-default"

    @pytest.mark.asyncio
    async def test_a_platform_default_says_so(self, env: Any, wired: Any) -> None:
        text = wired(_Text({"openai-compatible", "openai"}))
        await env.run(activities.generate, _input(text_fallback=_block()))
        assert self._served(text)["leg"] == "platform-default"

    @pytest.mark.asyncio
    async def test_the_primary_stays_unstamped(self, env: Any, wired: Any) -> None:
        text = wired(_Text(set()))
        await env.run(activities.generate, _input(text_fallback=_block()))
        assert "leg" not in self._served(text)


class TestTheClientBody:
    @pytest.mark.asyncio
    async def test_retry_config_and_candidate_reach_the_body(self) -> None:
        client = TextClient(base_url="http://text", service_token="t")
        _url, body, _headers = await client._prepare(**_prepare_args(retry_config={"max_retries": 1, "total_budget_ms": 8000}, candidate_kind="platform-default"))
        assert body["retry_config"] == {"max_retries": 1, "total_budget_ms": 8000}
        assert (body["candidate_kind"], body["candidate_tier"]) == ("platform-default", 3)

    @pytest.mark.asyncio
    async def test_nothing_is_sent_when_nothing_is_stated(self) -> None:
        client = TextClient(base_url="http://text", service_token="t")
        _url, body, _headers = await client._prepare(**_prepare_args())
        assert "retry_config" not in body
        assert "candidate_kind" not in body


def _prepare_args(**over: Any) -> dict[str, Any]:
    return {
        "tenant_id": _TENANT,
        "prompt": "p",
        "system_prompt": None,
        "provider": "lm-studio",
        "model": "m",
        "temperature": None,
        "max_tokens": None,
        "top_p": None,
        "response_format": None,
        "context": None,
        "idempotency_key": None,
        "provider_override": {"api_key": "k"},
        "provider_locality": None,
        "known_phi": None,
        "stream": False,
        **over,
    }
