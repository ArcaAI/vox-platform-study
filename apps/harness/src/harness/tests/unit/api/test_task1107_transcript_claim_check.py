"""TASK-1107 — ``document:start`` keeps the transcript OUT of Temporal workflow history.

The gateway sends the whole transcript inline on every ``document:start``. Temporal records
workflow inputs unencrypted (``pydantic_data_converter``, no codec), so the harness stores the
transcript in the claim-check store first and starts the workflow with an EMPTY inline field plus
a tenant-prefixed ``ClaimCheckRef``. This is a PHI decision, not a size one: it applies to every
non-empty transcript regardless of ``min_bytes`` or ``HARNESS_CLAIM_CHECK_ENABLED``, and a store
failure fails the start (never an inline fallback).
"""

from __future__ import annotations

from collections.abc import AsyncGenerator
from unittest.mock import AsyncMock, MagicMock

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from pydantic import SecretStr

from harness.api.endpoints import internal
from harness.core.config import ClaimCheckConfig, Settings
from harness.main import create_app
from harness.temporal.claim_check import load_blob
from harness.tests.unit.transcript_store_support import install_transcript_store

_TOKEN = "shared-secret"
_HEADERS = {"X-Service-Token": _TOKEN}
_URL = "/api/v1/internal/consultations/c-1/document:start"
_TRANSCRIPT = "Doctor: any chest pain? Patient: yes, since Tuesday."


def _app(**settings_kw) -> tuple:
    settings = Settings(
        service_token=SecretStr(_TOKEN),
        internal_access_token=SecretStr(_TOKEN),
        log_level="debug",
        **settings_kw,
    )
    app = create_app(settings_override=settings)
    handle = MagicMock()
    handle.id = "harness-doc-c-1"
    client = MagicMock()
    client.start_workflow = AsyncMock(return_value=handle)
    app.state.temporal_client = client
    return app, client


@pytest_asyncio.fixture
async def harness(monkeypatch) -> AsyncGenerator[tuple, None]:
    store = install_transcript_store(monkeypatch)
    app, client = _app()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as http:
        yield http, client, store


async def _post(http, tenant_id: str = "t-1", **body):
    return await http.post(_URL, headers=_HEADERS, json={"tenantId": tenant_id, **body})


class TestTranscriptLeavesWorkflowHistory:
    @pytest.mark.asyncio
    async def test_workflow_starts_with_empty_inline_and_a_ref_that_round_trips(self, harness):
        http, client, store = harness
        resp = await _post(http, transcriptText=_TRANSCRIPT)
        assert resp.status_code == 200
        wf_input = client.start_workflow.call_args.args[1]
        assert wf_input.transcript_text == ""
        ref = wf_input.transcript_ref
        assert ref is not None
        assert await load_blob(ref, store=store) == _TRANSCRIPT

    @pytest.mark.asyncio
    async def test_the_ref_is_tenant_prefixed(self, harness):
        http, client, _store = harness
        tenant = "0199a000-0000-7000-8000-0000000000a1"
        await _post(http, tenant_id=tenant, transcriptText="x")
        ref = client.start_workflow.call_args.args[1].transcript_ref
        assert ref.key.startswith(f"{tenant}/")

    @pytest.mark.asyncio
    async def test_a_tiny_transcript_is_still_offloaded_min_bytes_is_not_consulted(self, harness):
        http, client, _store = harness
        await _post(http, transcriptText="hi")
        wf_input = client.start_workflow.call_args.args[1]
        assert wf_input.transcript_text == ""
        assert wf_input.transcript_ref is not None

    @pytest.mark.asyncio
    async def test_the_phi_decision_ignores_the_claim_check_enabled_flag(self, monkeypatch):
        store = install_transcript_store(monkeypatch)
        app, client = _app(claim_check=ClaimCheckConfig(enabled=False, store="s3"))
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as http:
            resp = await _post(http, transcriptText=_TRANSCRIPT)
        assert resp.status_code == 200
        wf_input = client.start_workflow.call_args.args[1]
        assert wf_input.transcript_text == ""
        assert await load_blob(wf_input.transcript_ref, store=store) == _TRANSCRIPT

    @pytest.mark.asyncio
    async def test_an_empty_transcript_stores_nothing_and_carries_no_ref(self, harness):
        http, client, store = harness
        resp = await _post(http)
        assert resp.status_code == 200
        wf_input = client.start_workflow.call_args.args[1]
        assert wf_input.transcript_text == ""
        assert wf_input.transcript_ref is None
        assert store._data == {}

    @pytest.mark.asyncio
    async def test_the_serialized_workflow_input_never_contains_the_transcript(self, harness):
        http, client, _store = harness
        await _post(http, transcriptText=_TRANSCRIPT)
        wf_input = client.start_workflow.call_args.args[1]
        assert "chest pain" not in wf_input.model_dump_json()


class TestStoreFailureFailsTheStart:
    @pytest.mark.asyncio
    async def test_a_failing_store_is_a_503_and_no_workflow_is_started(self, monkeypatch):
        store = install_transcript_store(monkeypatch)

        async def _boom(*_a, **_k):
            raise ConnectionError("minio down")

        monkeypatch.setattr(store, "put", _boom)
        app, client = _app()
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as http:
            resp = await _post(http, transcriptText=_TRANSCRIPT)
        assert resp.status_code == 503
        assert "TRANSCRIPT_CLAIM_CHECK_UNAVAILABLE" in resp.json()["detail"]
        # The transcript is PHI: the error body never echoes it.
        assert "chest pain" not in resp.text
        client.start_workflow.assert_not_called()

    @pytest.mark.asyncio
    async def test_the_process_local_memory_backend_is_refused_in_every_environment(
        self, monkeypatch
    ):
        # The dispatcher and the worker are two processes: a blob written to a per-process
        # dict can never be read by the worker, so `memory` is not a store for this path.
        monkeypatch.setenv("HARNESS_CLAIM_CHECK_STORE", "memory")

        async def _open(*_a, **_k):
            raise AssertionError("must not open a store for the memory backend")

        monkeypatch.setattr(internal, "open_store", _open)
        app, client = _app()
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as http:
            resp = await _post(http, transcriptText=_TRANSCRIPT)
        assert resp.status_code == 503
        assert "TRANSCRIPT_CLAIM_CHECK_UNAVAILABLE" in resp.json()["detail"]
        client.start_workflow.assert_not_called()

    @pytest.mark.asyncio
    async def test_a_tenant_id_that_cannot_be_a_key_prefix_is_a_422_and_not_started(self, harness):
        http, client, store = harness
        resp = await _post(http, tenant_id="t-1/../other", transcriptText=_TRANSCRIPT)
        assert resp.status_code == 422
        client.start_workflow.assert_not_called()
        assert store._data == {}
