"""TASK-1150 (AC-29, AC-30, AC-31) — one attempt row per call to a model this service holds.

The models are fakes: nothing here loads or calls one.
"""

from __future__ import annotations

import dataclasses
from contextlib import asynccontextmanager
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
import structlog.contextvars
from hope_obs.inference_attempt import InferenceAttempt

from nlp.core import inference_attempts

TENANT = "11111111-1111-1111-1111-111111111111"
MODEL = "fastino/gliner2-privacy-filter-PII-multi"
SECRET = "SECRET-PATIENT-MRN-0042"


@pytest.fixture
def rows(monkeypatch: pytest.MonkeyPatch) -> list[InferenceAttempt]:
    captured: list[InferenceAttempt] = []
    monkeypatch.setattr(inference_attempts, "record_attempt", captured.append)
    return captured


def _no_content(row: InferenceAttempt) -> None:
    for item in dataclasses.fields(row):
        assert SECRET not in str(getattr(row, item.name)), item.name


def _fake_acquire(instance: Any) -> Any:
    @asynccontextmanager
    async def _acquire(model_name: str, model_path: str | None = None) -> Any:
        yield instance

    return _acquire


class _Guard:
    device = "cuda"

    async def batch_extract_entities(self, texts, labels, threshold, batch_size=8):
        return [
            [{"label": "mrn", "start": 0, "end": len(SECRET), "score": 0.9, "text": SECRET}]
            for _ in texts
        ]


def _pii_body(**extra: Any) -> dict[str, Any]:
    return {
        "text": f"{SECRET} is the number",
        "model_name": MODEL,
        "labels": ["mrn"],
        "tenant_id": TENANT,
        **extra,
    }


class TestGuardRoutes:
    def test_a_call_is_one_row_with_occupancy_labelled_apportioned(
        self, client: Any, monkeypatch: pytest.MonkeyPatch, rows: list[InferenceAttempt]
    ) -> None:
        import nlp.api.v1.rest.guard as guard_module

        monkeypatch.setattr(guard_module, "_acquire_guard", _fake_acquire(_Guard()))
        response = client.post("/api/v1/guard/pii", json=_pii_body())
        assert response.status_code == 200
        assert len(rows) == 1
        row = rows[0]
        assert (row.service, row.operation, row.model) == ("nlp", "guard.pii", MODEL)
        assert (row.status, row.tenant_id) == ("ok", TENANT)
        assert row.request_chars == len(f"{SECRET} is the number")
        assert (row.deployment, row.locality, row.funding_tier) == (
            "SELF_HOSTED",
            "local",
            "platform",
        )
        assert row.gpu_source == "apportioned"
        assert row.gpu_seconds == response.json()["inference_ms"] / 1000
        assert (row.cpu_seconds, row.cpu_source) == (None, "unavailable")
        assert (row.memory_mb, row.memory_source) == (None, "unavailable")
        _no_content(row)

    def test_a_failed_model_is_a_row_naming_the_real_class_and_no_message(
        self, client: Any, monkeypatch: pytest.MonkeyPatch, rows: list[InferenceAttempt]
    ) -> None:
        class _Broken:
            async def batch_extract_entities(self, texts, labels, threshold, batch_size=8):
                raise ValueError(SECRET)

        import nlp.api.v1.rest.guard as guard_module

        monkeypatch.setattr(guard_module, "_acquire_guard", _fake_acquire(_Broken()))
        assert client.post("/api/v1/guard/pii", json=_pii_body()).status_code == 503
        assert [(row.status, row.error_class, row.http_status) for row in rows] == [
            ("error", "ValueError", 503)
        ]
        _no_content(rows[0])

    def test_a_refused_request_asked_no_model_anything(
        self, client: Any, rows: list[InferenceAttempt]
    ) -> None:
        assert client.post("/api/v1/guard/pii", json=_pii_body(model_name=None)).status_code == 503
        body = _pii_body()
        del body["tenant_id"]
        assert client.post("/api/v1/guard/pii", json=body).status_code == 428
        assert rows == []

    def test_a_503_raised_before_any_model_ran_is_no_attempt(
        self, client: Any, rows: list[InferenceAttempt]
    ) -> None:
        # A selected model with an empty taxonomy: refused, with nothing underneath it.
        assert client.post("/api/v1/guard/pii", json=_pii_body(labels=[])).status_code == 503
        assert rows == []

    def test_the_judge_counts_both_turns(
        self, client: Any, monkeypatch: pytest.MonkeyPatch, rows: list[InferenceAttempt]
    ) -> None:
        import nlp.api.v1.rest.guard as guard_module

        judge = MagicMock(device="cpu")
        judge.judge = AsyncMock(
            return_value=MagicMock(
                tier="Safe", categories=[], refusal=None, reason=None, latency_ms=7
            )
        )
        monkeypatch.setattr(guard_module, "_acquire_judge", _fake_acquire(judge))
        response = client.post(
            "/api/v1/guard/judge",
            json={
                "prompt": SECRET,
                "response": "ok",
                "mode": "response",
                "protocol": "qwen3guard_native",
                "max_new_tokens": 8,
                "temperature": 0.0,
                "model_name": MODEL,
            },
            headers={"X-Tenant-Id": TENANT},
        )
        assert response.status_code == 200, response.text
        assert rows[0].operation == "guard.judge"
        assert rows[0].request_chars == len(SECRET) + 2
        assert (rows[0].cpu_seconds, rows[0].cpu_source) == (0.007, "apportioned")
        _no_content(rows[0])


class TestClassifyRoutes:
    def test_a_delegated_topic_is_counted_by_text_not_here(
        self, client: Any, rows: list[InferenceAttempt]
    ) -> None:
        external = MagicMock()
        external.generate_label_with_usage = AsyncMock(side_effect=RuntimeError("no text"))
        client.post(
            "/api/v1/classify/topic",
            json={"text": SECRET, "topics": ["a"], "tenant_id": TENANT},
            headers={"X-Tenant-Id": TENANT},
        )
        assert rows == []

    def test_a_token_classification_failure_writes_a_row(
        self, client: Any, monkeypatch: pytest.MonkeyPatch, rows: list[InferenceAttempt]
    ) -> None:
        import nlp.api.v1.rest.classify as classify_module

        broken = MagicMock(is_initialized=True)
        monkeypatch.setattr(classify_module, "pinned_token_classifier", _fake_acquire(broken))
        monkeypatch.setattr(
            classify_module, "run_ner_pass", AsyncMock(side_effect=ValueError(SECRET))
        )
        response = client.post(
            "/api/v1/classify/tokens",
            json={"text": SECRET, "model_name": MODEL},
            headers={"X-Tenant-Id": TENANT},
        )
        assert response.status_code == 500
        assert [(row.operation, row.error_class) for row in rows] == [
            ("classify.tokens", "ValueError")
        ]
        _no_content(rows[0])

    def test_a_route_with_no_tenant_in_its_body_takes_what_the_middleware_bound(
        self, rows: list[InferenceAttempt]
    ) -> None:
        with structlog.contextvars.bound_contextvars(tenantId=TENANT, requestId="req-1"):
            call = inference_attempts.ModelCall(
                operation="classify.tokens", tenant_id=None, model=MODEL, chars=1
            )
        call.succeed(None)
        assert rows[0].tenant_id == TENANT

    def test_each_call_is_its_own_request_never_the_callers(
        self, rows: list[InferenceAttempt]
    ) -> None:
        # TASK-1166 F-10: a guard / NER call made inside a text generation carried the generation's
        # request id, so Inference activity counted it as an attempt of that generation and named its
        # model as "served by". A model call here is its own request; the trace id still links them.
        with structlog.contextvars.bound_contextvars(tenantId=TENANT, requestId="req-text-1"):
            for _ in range(2):
                inference_attempts.ModelCall(
                    operation="guardrail.pii", tenant_id=None, model=MODEL, chars=1
                ).succeed(None)
        ids = [row.request_id for row in rows]
        assert "req-text-1" not in ids
        assert all(ids) and len(set(ids)) == 2


class TestWebSocket:
    async def test_a_message_is_a_row(self, rows: list[InferenceAttempt]) -> None:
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
        await process({"text": SECRET, "model_name": MODEL, "tenant_id": TENANT})
        assert [(row.operation, row.status, row.tenant_id) for row in rows] == [
            ("classify.text.ws", "ok", TENANT)
        ]
        assert rows[0].cpu_seconds == 0.005
        _no_content(rows[0])


class TestItCannotHurtTheCall:
    def test_a_recorder_that_raises_changes_nothing(
        self, client: Any, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        import nlp.api.v1.rest.guard as guard_module

        def _boom(_: InferenceAttempt) -> None:
            raise RuntimeError("recorder down")

        monkeypatch.setattr(inference_attempts, "record_attempt", _boom)
        monkeypatch.setattr(guard_module, "_acquire_guard", _fake_acquire(_Guard()))
        assert client.post("/api/v1/guard/pii", json=_pii_body()).status_code == 200


class TestEmitter:
    def test_a_missing_token_disables_emission_with_one_warning(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        configured: list[Any] = []
        warning = MagicMock()
        monkeypatch.setattr(
            inference_attempts, "configure_attempt_emitter", lambda **kw: configured.append(kw)
        )
        monkeypatch.setattr(inference_attempts.logger, "warning", warning)
        inference_attempts.start_attempt_emitter(gateway_url="http://gw", service_token="")
        assert configured == []
        warning.assert_called_once()

    def test_the_lifespan_starts_and_stops_it(self, mock_services: Any) -> None:
        from fastapi.testclient import TestClient

        from nlp.app import get_app

        with (
            patch.object(inference_attempts, "start_attempt_emitter") as start,
            patch.object(inference_attempts, "shutdown_attempt_emitter") as stop,
        ):
            with TestClient(get_app()):
                start.assert_called_once()
            stop.assert_called_once()


class TestARouteCalledDirectly:
    async def test_a_positional_request_is_still_metered(
        self, rows: list[InferenceAttempt]
    ) -> None:
        from types import SimpleNamespace

        @inference_attempts.metered_route("classify.text")
        async def route(request: Any) -> Any:
            return SimpleNamespace(inference_ms=4, device="cpu")

        await route(SimpleNamespace(text="x", model_name=MODEL, tenant_id=TENANT))
        assert [row.operation for row in rows] == ["classify.text"]

    async def test_a_request_it_cannot_read_still_runs_the_route(
        self, rows: list[InferenceAttempt]
    ) -> None:
        from types import SimpleNamespace

        @inference_attempts.metered_route("classify.text", chars=lambda r: len(r.missing))
        async def route(request: Any) -> str:
            return "served"

        assert await route(request=SimpleNamespace(model_name=MODEL)) == "served"
        assert rows == []
