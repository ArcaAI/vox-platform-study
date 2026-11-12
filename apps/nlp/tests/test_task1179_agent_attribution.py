"""TASK-1179 — an NLP model call names the agent its caller ran for (attribution only).

Guardrail screens an agent's generation and calls `/guard/*` here; harness and the gateway call
`/classify/*` and `/diagnosis/*`. Each request may carry `agent_slug`. It lands on the attempt
row (AI Activity's "Agent" column) and on the request's log lines, and changes nothing else.
"""

from __future__ import annotations

from contextlib import asynccontextmanager
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import pytest
from hope_obs import bound_agent_slug
from hope_obs.inference_attempt import InferenceAttempt

from nlp.core import inference_attempts

TENANT = "11111111-1111-1111-1111-111111111111"
MODEL = "fastino/gliner2-privacy-filter-PII-multi"
AGENT = "soap-note-writer"


@pytest.fixture
def rows(monkeypatch: pytest.MonkeyPatch) -> list[InferenceAttempt]:
    captured: list[InferenceAttempt] = []
    monkeypatch.setattr(inference_attempts, "record_attempt", captured.append)
    return captured


def _fake_acquire(instance: Any) -> Any:
    @asynccontextmanager
    async def _acquire(model_name: str, model_path: str | None = None) -> Any:
        yield instance

    return _acquire


class _Guard:
    """A PII model that remembers which agent the request's log lines named while it ran."""

    device = "cuda"

    def __init__(self) -> None:
        self.seen_agent: str | None = "unset"

    async def batch_extract_entities(self, texts, labels, threshold, batch_size=8):
        self.seen_agent = bound_agent_slug()
        return [[] for _ in texts]


def _pii_body(**extra: Any) -> dict[str, Any]:
    return {"text": "x", "model_name": MODEL, "labels": ["mrn"], "tenant_id": TENANT, **extra}


@pytest.fixture
def guard(monkeypatch: pytest.MonkeyPatch) -> _Guard:
    import nlp.api.v1.rest.guard as guard_module

    instance = _Guard()
    monkeypatch.setattr(guard_module, "_acquire_guard", _fake_acquire(instance))
    return instance


class TestTheRowNamesTheAgent:
    def test_a_guard_call_for_an_agent_is_that_agents_row(
        self, client: Any, guard: _Guard, rows: list[InferenceAttempt]
    ) -> None:
        response = client.post("/api/v1/guard/pii", json=_pii_body(agent_slug=AGENT))
        assert response.status_code == 200, response.text
        assert [row.agent_slug for row in rows] == [AGENT]

    def test_the_agent_is_on_the_requests_log_lines_while_the_model_runs(
        self, client: Any, guard: _Guard, rows: list[InferenceAttempt]
    ) -> None:
        client.post("/api/v1/guard/pii", json=_pii_body(agent_slug=AGENT))
        assert guard.seen_agent == AGENT

    def test_no_agent_is_no_agent(
        self, client: Any, guard: _Guard, rows: list[InferenceAttempt]
    ) -> None:
        assert client.post("/api/v1/guard/pii", json=_pii_body()).status_code == 200
        assert [row.agent_slug for row in rows] == [None]
        assert guard.seen_agent is None

    def test_a_malformed_slug_is_dropped_and_the_call_still_runs(
        self, client: Any, guard: _Guard, rows: list[InferenceAttempt]
    ) -> None:
        response = client.post("/api/v1/guard/pii", json=_pii_body(agent_slug="not a slug"))
        assert response.status_code == 200
        assert [row.agent_slug for row in rows] == [None]

    def test_a_token_classification_for_an_agent_is_that_agents_row(
        self, client: Any, monkeypatch: pytest.MonkeyPatch, rows: list[InferenceAttempt]
    ) -> None:
        import nlp.api.v1.rest.classify as classify_module

        monkeypatch.setattr(
            classify_module,
            "pinned_token_classifier",
            _fake_acquire(MagicMock(is_initialized=True)),
        )
        monkeypatch.setattr(
            classify_module, "run_ner_pass", AsyncMock(side_effect=ValueError("boom"))
        )
        client.post(
            "/api/v1/classify/tokens",
            json={"text": "x", "model_name": MODEL, "agent_slug": AGENT},
            headers={"X-Tenant-Id": TENANT},
        )
        assert [(row.operation, row.agent_slug) for row in rows] == [("classify.tokens", AGENT)]


class TestWebSocket:
    async def test_a_message_for_an_agent_is_that_agents_row(
        self, rows: list[InferenceAttempt]
    ) -> None:
        from nlp.api.v1.ws.classify import _bounded
        from nlp.schemas.classification import WebSocketTextClassifyIncoming

        service = MagicMock()
        service.process = AsyncMock(return_value=MagicMock(inference_ms=5, device="cpu"))
        process = _bounded(
            _fake_acquire(service),
            WebSocketTextClassifyIncoming.model_validate,
            "text classification",
            TENANT,
        )
        await process({"text": "x", "model_name": MODEL, "tenant_id": TENANT, "agent_slug": AGENT})
        await process({"text": "x", "model_name": MODEL, "tenant_id": TENANT})
        # Per message: one socket's messages never inherit each other's agent.
        assert [row.agent_slug for row in rows] == [AGENT, None]
        assert bound_agent_slug() is None


class TestItIsAttributionOnly:
    def test_the_agent_changes_nothing_in_the_answer(
        self, client: Any, guard: _Guard, rows: list[InferenceAttempt]
    ) -> None:
        without = client.post("/api/v1/guard/pii", json=_pii_body()).json()
        with_agent = client.post("/api/v1/guard/pii", json=_pii_body(agent_slug=AGENT)).json()
        for answer in (without, with_agent):
            answer.pop("inference_ms", None)
        assert with_agent == without

    @pytest.mark.parametrize(
        "schema",
        [
            "nlp.schemas.guard:GuardPiiRequest",
            "nlp.schemas.guard:GuardClassifyRequest",
            "nlp.schemas.guard:GuardJudgeRequest",
            "nlp.schemas.guard:GuardEntailmentRequest",
            "nlp.schemas.classification:TextClassificationRequest",
            "nlp.schemas.classification:MultiLabelClassificationRequest",
            "nlp.schemas.classification:TokenClassificationRequest",
            "nlp.schemas.diagnosis:DiagnosisSuggestionRequest",
        ],
    )
    def test_every_metered_request_accepts_an_optional_agent(self, schema: str) -> None:
        import importlib

        module, name = schema.split(":")
        field = getattr(importlib.import_module(module), name).model_fields["agent_slug"]
        assert field.is_required() is False
        assert field.default is None
