"""TASK-1179 — guardrail passes the agent it screens for on to the peers it calls.

The caller (text, harness) names the agent in the screen body. Guardrail binds it for the
request, and every `apps/nlp` and `apps/text` judge call it makes while screening carries it as
an explicit `agent_slug` body field (OD-1), so those peers' attempt rows and log lines name it.
Attribution only: the verdict never depends on it.
"""

from __future__ import annotations

import json
from collections.abc import Iterator
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from fastapi import HTTPException
from hope_obs import bind_agent_slug, bound_agent_slug, clear_request_context

from guardrail.services.external_nlp_client import NlpGuardClient

TENANT = "50000000-0000-0000-0000-000000000000"
AGENT = "soap-note-writer"


@pytest.fixture(autouse=True)
def _clean_context() -> Iterator[None]:
    clear_request_context()
    yield
    clear_request_context()


def _capturing_http(answer: dict[str, Any]) -> tuple[httpx.AsyncClient, list[dict[str, Any]]]:
    bodies: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        bodies.append(json.loads(request.content))
        return httpx.Response(200, json=answer)

    return httpx.AsyncClient(transport=httpx.MockTransport(handler)), bodies


def _nlp(http: httpx.AsyncClient) -> NlpGuardClient:
    return NlpGuardClient(
        base_url="http://nlp",
        service_token="tok",
        http_client=http,
        tenant_id=TENANT,
        model_id="m-1",
        labels=["mrn"],
    )


def _judge(http: httpx.AsyncClient) -> Any:
    from guardrail.services.external_text_client import TextJudgeClient

    return TextJudgeClient(
        base_url="http://text",
        http_client=http,
        service_token="tok",
        provider="lm-studio",
        model="m-1",
        tenant_id=TENANT,
        criteria="c",
        temperature=0.0,
        max_tokens=8,
        timeout_s=1.0,
    )


class TestNlpCallsCarryTheAgent:
    @pytest.mark.asyncio
    async def test_a_bound_agent_rides_the_nlp_body(self) -> None:
        http, bodies = _capturing_http({"entities": []})
        bind_agent_slug(AGENT)
        await _nlp(http).extract_pii_entities("text")
        assert bodies[0]["agent_slug"] == AGENT

    @pytest.mark.asyncio
    async def test_no_agent_sends_no_field(self) -> None:
        http, bodies = _capturing_http({"entities": []})
        await _nlp(http).extract_pii_entities("text")
        assert "agent_slug" not in bodies[0]

    def test_the_agent_is_never_a_header(self) -> None:
        bind_agent_slug(AGENT)
        assert not any("agent" in name.lower() for name in _nlp(httpx.AsyncClient())._headers())


class TestJudgeCallsCarryTheAgent:
    @pytest.mark.asyncio
    async def test_a_bound_agent_rides_the_judge_body(self) -> None:
        http, bodies = _capturing_http({"content": "{}"})
        bind_agent_slug(AGENT)
        await _judge(http).judge_raw(prompt="p", system_prompt="s", schema={"type": "object"})
        assert bodies[0]["agent_slug"] == AGENT

    @pytest.mark.asyncio
    async def test_no_agent_sends_no_field(self) -> None:
        http, bodies = _capturing_http({"content": "{}"})
        await _judge(http).judge_raw(prompt="p", system_prompt="s", schema={"type": "object"})
        assert "agent_slug" not in bodies[0]


def _request() -> Any:
    outbox = SimpleNamespace(append=lambda *_a, **_k: _true())
    return SimpleNamespace(
        app=SimpleNamespace(state=SimpleNamespace(admission_gates={}, evaluation_outbox=outbox)),
        headers={"X-Tenant-Id": TENANT},
    )


async def _true() -> bool:
    return True


class _StopScreen(Exception):
    pass


class TestTheScreenBindsItsAgent:
    @pytest.mark.asyncio
    @pytest.mark.parametrize("direction", ["inbound", "outbound"])
    async def test_the_agent_is_bound_while_screening(
        self, monkeypatch: pytest.MonkeyPatch, direction: str
    ) -> None:
        import guardrail.api.endpoints.screen as screen_mod

        seen: list[str | None] = []

        async def _build(app_state: Any, tenant_id: str, **_: Any) -> Any:
            seen.append(bound_agent_slug())
            raise _StopScreen

        monkeypatch.setattr(screen_mod, "build_screener", _build)
        if direction == "inbound":
            body: Any = screen_mod.InboundScreenRequest(prompt="hi", agent_slug=AGENT)
            route: Any = screen_mod.screen_inbound
        else:
            body = screen_mod.OutboundScreenRequest(response="hi", agent_slug=AGENT)
            route = screen_mod.screen_outbound
        # The stub stops the screen, which the route answers as a fail-closed 503.
        with pytest.raises(HTTPException):
            await route(body, _request())
        assert seen == [AGENT]
