"""TASK-1179 — a safety-plane judgement names the agent whose generation it screens.

Guardrail sends `agent_slug` on `/internal/judge`. The judge writes no attempt rows, so the
agent goes on the request's log lines (``agentSlug``) and changes nothing else.
"""

from __future__ import annotations

from typing import Any

import pytest
from hope_obs import bound_agent_slug

from text.tests.unit.test_judge_route import (  # noqa: F401 — pytest fixtures
    JUDGE_PATH,
    _payload,
    _stats,
    client_factory,
    mock_provider,
    mock_registry,
    mock_task_manager,
)

AGENT = "soap-note-writer"


@pytest.fixture
def seen(mock_provider: Any) -> list[str | None]:  # noqa: F811 — imported fixture
    agents: list[str | None] = []

    async def _generate(*args: Any, **kwargs: Any) -> Any:
        agents.append(bound_agent_slug())
        return ('{"allowed": true}', "", _stats())

    mock_provider.generate.side_effect = _generate
    return agents


@pytest.mark.asyncio
async def test_the_judgements_log_lines_name_the_agent(
    client_factory,  # noqa: F811 — imported fixture
    seen,
) -> None:
    client, _ = await client_factory()
    response = await client.post(JUDGE_PATH, json=_payload(agent_slug=AGENT))
    assert response.status_code == 200, response.text
    assert seen == [AGENT]


@pytest.mark.asyncio
async def test_no_agent_is_no_agent_and_a_malformed_one_is_dropped(
    client_factory,  # noqa: F811 — imported fixture
    seen,
) -> None:
    client, _ = await client_factory()
    assert (await client.post(JUDGE_PATH, json=_payload())).status_code == 200
    assert (await client.post(JUDGE_PATH, json=_payload(agent_slug="a b"))).status_code == 200
    assert seen == [None, None]


@pytest.mark.asyncio
async def test_a_generations_log_lines_name_its_agent(monkeypatch: pytest.MonkeyPatch) -> None:
    """OD-4: `/generate` binds its own `agent_slug` too, so Loki can filter text by agent."""
    from text.core import inference_attempts
    from text.tests.unit.test_task1150_inference_attempts import _app, _post, _Provider

    bound_while_recording: list[str | None] = []
    monkeypatch.setattr(
        inference_attempts,
        "record_attempt",
        lambda _row: bound_while_recording.append(bound_agent_slug()),
    )
    response = await _post(_app(_Provider()), agent_slug=AGENT)
    assert response.status_code == 200
    assert bound_while_recording and set(bound_while_recording) == {AGENT}


@pytest.mark.asyncio
async def test_the_agent_changes_nothing_in_the_answer(
    client_factory,  # noqa: F811 — imported fixture
    seen,
) -> None:
    client, _ = await client_factory()
    without = (await client.post(JUDGE_PATH, json=_payload())).json()
    with_agent = (await client.post(JUDGE_PATH, json=_payload(agent_slug=AGENT))).json()
    assert with_agent["content"] == without["content"]
    assert with_agent["model"] == without["model"]
