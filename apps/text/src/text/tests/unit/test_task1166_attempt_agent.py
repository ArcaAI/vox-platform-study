"""TASK-1166 L3 — an attempt row names the agent it ran for, from the request's ``agent_slug``.

A slug the row's pattern would refuse costs that column, never the row (``agent_slug_token``).
"""

from __future__ import annotations

from typing import Any

import pytest
from hope_obs.inference_attempt import InferenceAttempt

from text.core import inference_attempts
from text.tests.unit.test_task1150_inference_attempts import (
    _app,
    _post,
    _Provider,
    _run_stream,
    _stream_request,
)


@pytest.fixture
def rows(monkeypatch: pytest.MonkeyPatch) -> list[InferenceAttempt]:
    captured: list[InferenceAttempt] = []
    monkeypatch.setattr(inference_attempts, "record_attempt", captured.append)
    return captured


class TestAgentOnTheRow:
    async def test_the_request_agent_reaches_every_row(self, rows: list[InferenceAttempt]) -> None:
        response = await _post(_app(_Provider([RuntimeError("x")])), agent_slug="clinic-summarizer")
        assert response.status_code == 200
        assert [row.agent_slug for row in rows] == ["clinic-summarizer", "clinic-summarizer"]

    async def test_no_agent_is_no_slug(self, rows: list[InferenceAttempt]) -> None:
        await _post(_app(_Provider()))
        assert rows[0].agent_slug is None

    @pytest.mark.parametrize("slug", ["two words", "-x", "a" * 150])
    async def test_a_slug_that_is_not_a_token_drops_the_column_not_the_row(
        self,
        rows: list[InferenceAttempt],
        slug: str,
    ) -> None:
        response = await _post(_app(_Provider()), agent_slug=slug)
        assert response.status_code == 200
        assert len(rows) == 1
        assert rows[0].agent_slug is None

    async def test_a_stream_carries_it_too(self, rows: list[InferenceAttempt]) -> None:
        extra: dict[str, Any] = {"agent_slug": "live-summary"}
        await _run_stream(_Provider(), _stream_request(**extra))
        assert rows[0].agent_slug == "live-summary"
