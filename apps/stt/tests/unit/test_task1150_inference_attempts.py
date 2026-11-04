"""TASK-1150 (AC-29, AC-30, AC-31, A-3) — STT's attempt rows.

A batch job writes one row per job attempt. A streaming session writes one per engine it ran on, and
a failed window is only a span. Rows are captured where they leave the service.
"""

from __future__ import annotations

import dataclasses
from typing import Any
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from hope_obs.inference_attempt import InferenceAttempt
from tests.unit.test_transcribe_file_fallback_task567 import _harness, _make_result

from stt.core import inference_attempts
from stt.core.exceptions import CloudASRTranscriptionError
from stt.pipeline.spec import bundle_from_resolved
from stt.streaming.attempt_ledger import SessionAttemptLedger
from stt.streaming.usage_segments import EngineUsageCounters
from stt.transcription.attempt_legs import AttemptLeg, compute_fields, leg_of
from stt.transcription.workers.transcribe_file import _transcribe_file_async
from tests.helpers.resolved_spec import FALLBACK_KEY, PRIMARY_KEY, resolved_spec

TENANT = "11111111-1111-1111-1111-111111111111"
SECRET = "SECRET-PATIENT-MRN-0042"


@pytest.fixture
def rows(monkeypatch: pytest.MonkeyPatch) -> list[InferenceAttempt]:
    captured: list[InferenceAttempt] = []
    monkeypatch.setattr(inference_attempts, "record_attempt", captured.append)
    return captured


def _no_content(row: InferenceAttempt) -> None:
    for item in dataclasses.fields(row):
        assert SECRET not in str(getattr(row, item.name)), item.name


async def _run_job(batch: AsyncMock) -> None:
    p1, p2, p3, p4, p5, p6, _ = _harness(batch=batch)
    with p1, p2, p3, p4, p5, p6:
        await _transcribe_file_async(
            job_id="job-1", tenant_id=TENANT, audio_uri="s3://a.wav", resolved_spec=resolved_spec()
        )


class TestBatch:
    async def test_a_clean_job_is_one_row(self, rows: list[InferenceAttempt]) -> None:
        result = _make_result(text=f"said {SECRET}")
        result.device = "cuda"
        result.processing_time_seconds = 1.5
        batch = AsyncMock()
        batch.transcribe = AsyncMock(return_value=result)
        await _run_job(batch)
        assert len(rows) == 1
        row = rows[0]
        assert (row.service, row.operation, row.request_id) == ("stt", "transcribe.batch", "job-1")
        assert (row.status, row.attempt, row.tier, row.candidate_kind) == ("ok", 0, 1, "primary")
        assert row.tenant_id == TENANT
        assert row.response_chars == len(f"said {SECRET}")
        assert (row.deployment, row.locality, row.funding_tier) == (
            "SELF_HOSTED",
            "local",
            "platform",
        )
        # Occupancy, not device time: enums.prisma:605-609.
        assert (row.gpu_seconds, row.gpu_source) == (1.5, "apportioned")
        assert (row.cpu_seconds, row.cpu_source) == (None, "unavailable")
        assert (row.memory_mb, row.memory_source) == (None, "unavailable")
        _no_content(row)

    async def test_a_failed_primary_and_its_fallback_are_two_rows(
        self, rows: list[InferenceAttempt]
    ) -> None:
        batch = AsyncMock()
        batch.transcribe = AsyncMock(
            side_effect=[CloudASRTranscriptionError(SECRET), _make_result()]
        )
        await _run_job(batch)
        assert [row.status for row in rows] == ["error", "ok"]
        assert rows[0].error_class == "CloudASRTranscriptionError"
        assert rows[0].candidate_kind == "primary"
        assert rows[1].candidate_kind.startswith("fallback-")
        assert rows[0].model != rows[1].model
        for row in rows:
            _no_content(row)

    async def test_a_recorder_that_raises_changes_nothing(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        def _boom(_: InferenceAttempt) -> None:
            raise RuntimeError("recorder down")

        monkeypatch.setattr(inference_attempts, "record_attempt", _boom)
        batch = AsyncMock()
        batch.transcribe = AsyncMock(return_value=_make_result())
        await _run_job(batch)
        assert batch.transcribe.await_count == 1


def _leg(deployment: str = "SELF_HOSTED", locality: str = "local") -> AttemptLeg:
    return AttemptLeg(
        provider="whisper_cpp",
        model="m",
        connection_id=None,
        endpoint_host=None,
        deployment=deployment,
        locality=locality,
        funding_tier="platform",
        candidate_kind="primary",
        tier=1,
    )


def _ledger() -> SessionAttemptLedger:
    return SessionAttemptLedger(tenant_id=TENANT, session_id="sess-1", local_device="cpu")


def _counters(seconds: float = 0.0, request: int = 0, source: str | None = None) -> Any:
    return EngineUsageCounters(
        processing_seconds=seconds, request_bytes=request, byte_source=source
    )


class TestCompute:
    def test_a_cloud_engine_claims_no_figure_even_on_a_gpu_host(self) -> None:
        assert compute_fields(_leg("CLOUD", "cloud"), 3.0, "cuda") == {}
        assert compute_fields(_leg("BYOK", "cloud"), 3.0, "cuda") == {}

    def test_an_unknown_device_claims_no_figure(self) -> None:
        assert compute_fields(_leg(), 3.0, None) == {}

    def test_a_platform_engine_reports_occupancy_as_apportioned(self) -> None:
        assert compute_fields(_leg(), 3.0, "cpu") == {"cpu_seconds": 3.0, "cpu_source": "apportioned"}
        assert compute_fields(_leg(), 3.0, "mps") == {"gpu_seconds": 3.0, "gpu_source": "apportioned"}


class TestLeg:
    def test_a_tenant_endpoint_is_local_tenant_funded_and_a_bare_host(self) -> None:
        spec = resolved_spec()
        chain = spec["fallback"]["chain"][0]
        asr = chain["models"]["asr"]
        asr["format"] = "openai-compatible"
        asr["libraryName"] = "openai-compatible"
        chain["connectionKey"] = "my-gpu"
        chain["connectionId"] = "conn-1"
        chain["candidateKind"] = "tenant-default"
        bundle = bundle_from_resolved(spec)
        leg = leg_of(
            bundle,
            FALLBACK_KEY,
            {"my-gpu": {"funding": "tenant", "base_url": "https://gpu.example.org:8443/v1"}},
        )
        assert (leg.locality, leg.funding_tier, leg.deployment) == ("local", "tenant", "BYOK")
        assert (leg.candidate_kind, leg.tier) == ("tenant-default", 2)
        assert (leg.connection_id, leg.endpoint_host) == ("conn-1", "gpu.example.org")

    def test_the_primary_of_a_platform_spec(self) -> None:
        leg = leg_of(bundle_from_resolved(resolved_spec()), PRIMARY_KEY, None)
        assert (leg.candidate_kind, leg.tier, leg.deployment) == ("primary", 1, "SELF_HOSTED")


class TestSessionLedger:
    def test_a_session_on_one_engine_is_one_row_however_many_windows(
        self, rows: list[InferenceAttempt]
    ) -> None:
        ledger = _ledger()
        ledger.open_leg(_leg(), _counters())
        for _ in range(50):
            ledger.note_final(f"words {SECRET}")
        assert rows == []  # written when the session ends
        ledger.close("closed", _counters(seconds=2.0))
        assert len(rows) == 1
        row = rows[0]
        assert (row.operation, row.request_id, row.status) == (
            "transcribe.stream",
            "sess-1",
            "ok",
        )
        assert row.response_chars == 50 * len(f"words {SECRET}")
        assert row.ttft_ms is not None
        assert (row.cpu_seconds, row.cpu_source) == (2.0, "apportioned")
        _no_content(row)

    def test_a_failed_window_is_a_span_and_no_row(self, rows: list[InferenceAttempt]) -> None:
        ledger = _ledger()
        ledger.open_leg(_leg(), _counters())
        with patch.object(inference_attempts, "_tracer") as tracer:
            with patch("stt.streaming.attempt_ledger.emit_window_failure") as span:
                ledger.note_window_failure(RuntimeError(SECRET))
        assert rows == []
        span.assert_called_once_with(provider="whisper_cpp", error_class="RuntimeError")
        tracer.assert_not_called()

    def test_an_engine_that_failed_over_ends_error_with_its_own_figures(
        self, rows: list[InferenceAttempt]
    ) -> None:
        ledger = _ledger()
        ledger.open_leg(_leg("BYOK", "cloud"), _counters(0.0, 0, "wire"))
        ledger.note_window_failure(RuntimeError(SECRET))
        ledger.switch_to(_leg(), _counters(4.0, 100, "wire"))
        assert [(row.attempt, row.status, row.error_class) for row in rows] == [
            (0, "error", "RuntimeError")
        ]
        assert rows[0].request_bytes == 100
        assert rows[0].cpu_source == "unavailable"
        ledger.close("closed", _counters(6.0, 100, "wire"))
        assert [(row.attempt, row.status) for row in rows] == [(0, "error"), (1, "ok")]
        # The second leg moved nothing and ran two seconds, whatever the first did.
        assert rows[1].request_bytes is None
        assert rows[1].cpu_seconds == 2.0
        for row in rows:
            _no_content(row)

    def test_a_manual_switch_from_a_healthy_engine_ends_it_ok(
        self, rows: list[InferenceAttempt]
    ) -> None:
        ledger = _ledger()
        ledger.open_leg(_leg(), _counters())
        ledger.note_window_failure(RuntimeError("blip"))
        ledger.note_final("recovered")
        ledger.switch_to(_leg(), _counters())
        assert rows[0].status == "ok"
        assert rows[0].error_class is None

    @pytest.mark.parametrize(
        ("outcome", "status"),
        [("closed", "ok"), ("recovered", "ok"), ("failed", "error"), ("reaped", "timeout")],
    )
    def test_how_the_session_ended_is_its_last_rows_status(
        self, rows: list[InferenceAttempt], outcome: str, status: str
    ) -> None:
        ledger = _ledger()
        ledger.open_leg(_leg(), _counters())
        ledger.close(outcome, _counters())
        assert rows[0].status == status


class TestSessionManagerHooks:
    def _manager(self) -> Any:
        from tests.unit.streaming.test_session_manager_teardown_summary import _make_manager

        manager = _make_manager()
        manager._register_resolved_spec("sess-1", resolved_spec())
        return manager

    async def test_removal_writes_the_row_once_even_on_an_abnormal_close(
        self, rows: list[InferenceAttempt]
    ) -> None:
        manager = self._manager()
        manager._open_attempt_ledger("sess-1", TENANT, PRIMARY_KEY)
        await manager.remove_session("sess-1")
        await manager.remove_session("sess-1")
        assert [row.status for row in rows] == ["error"]
        assert rows[0].request_id == "sess-1"

    async def test_a_recovered_session_is_written_as_ok(
        self, rows: list[InferenceAttempt]
    ) -> None:
        manager = self._manager()
        manager._open_attempt_ledger("sess-1", TENANT, PRIMARY_KEY)
        await manager.remove_session("sess-1", outcome="recovered")
        assert [row.status for row in rows] == ["ok"]

    async def test_a_switch_controllers_failure_reaches_the_ledger_and_a_swap_writes_a_row(
        self, rows: list[InferenceAttempt]
    ) -> None:
        manager = self._manager()
        manager._open_attempt_ledger("sess-1", TENANT, PRIMARY_KEY)
        controller = manager._make_switch_controller(
            session_id="sess-1",
            tenant_id=TENANT,
            primary_pipeline_id=PRIMARY_KEY,
            fallback_pipeline_id=FALLBACK_KEY,
            auto_switch_enabled=False,
        )
        await controller.record_failure(RuntimeError(SECRET))
        manager._switch_attempt_leg("sess-1", FALLBACK_KEY)
        assert [(row.status, row.error_class) for row in rows] == [("error", "RuntimeError")]
        await manager.remove_session("sess-1", outcome="closed")
        assert [row.status for row in rows] == ["error", "ok"]
        assert rows[1].candidate_kind.startswith("fallback-")

    async def test_a_final_transcript_is_counted_not_kept(
        self, rows: list[InferenceAttempt]
    ) -> None:
        manager = self._manager()
        manager._open_attempt_ledger("sess-1", TENANT, PRIMARY_KEY)
        manager._check_final_handover("sess-1", f"said {SECRET}")
        await manager.remove_session("sess-1", outcome="closed")
        assert rows[0].response_chars == len(f"said {SECRET}")
        _no_content(rows[0])

    def test_an_engine_that_could_not_start_gets_a_row(
        self, rows: list[InferenceAttempt]
    ) -> None:
        manager = self._manager()
        manager._record_failed_start("sess-1", TENANT, PRIMARY_KEY, RuntimeError(SECRET))
        assert [(row.status, row.error_class) for row in rows] == [("error", "RuntimeError")]
        _no_content(rows[0])

    def test_a_ledger_that_raises_never_reaches_the_audio_path(self) -> None:
        manager = self._manager()
        ledger = MagicMock()
        ledger.note_final.side_effect = RuntimeError("down")
        ledger.close.side_effect = RuntimeError("down")
        manager._session_attempt_ledgers["sess-1"] = ledger
        manager._note_attempt("sess-1", text="x")
        manager._close_attempt_ledger("sess-1", "closed")


class TestEmitter:
    def test_a_missing_token_disables_emission_with_one_warning(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        configured: list[Any] = []
        monkeypatch.setattr(
            inference_attempts, "configure_attempt_emitter", lambda **kw: configured.append(kw)
        )
        warning = MagicMock()
        monkeypatch.setattr(inference_attempts.logger, "warning", warning)
        inference_attempts.start_attempt_emitter(gateway_url="http://gw", service_token="")
        assert configured == []
        warning.assert_called_once()

    def test_a_configured_gateway_starts_the_emitter_as_stt(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        configured: list[Any] = []
        monkeypatch.setattr(
            inference_attempts, "configure_attempt_emitter", lambda **kw: configured.append(kw)
        )
        inference_attempts.start_attempt_emitter(gateway_url="http://gw", service_token="t")
        assert configured == [{"gateway_url": "http://gw", "service": "stt", "service_token": "t"}]

    async def test_the_worker_starts_and_stops_it(self) -> None:
        from stt import worker

        with (
            patch("stt.core.storage.minio_client.initialize_minio", new_callable=AsyncMock),
            patch("stt.core.storage.minio_client.close_minio", new_callable=AsyncMock),
            patch("stt.vad.silero_service.get_vad_service", return_value=AsyncMock()),
            patch.object(inference_attempts, "start_attempt_emitter") as start,
            patch.object(inference_attempts, "shutdown_attempt_emitter") as stop,
        ):
            await worker.initialize_services()
            start.assert_called_once()
            await worker.cleanup_services()
            stop.assert_called_once()

    async def test_the_app_lifespan_starts_and_stops_it(self) -> None:
        from fastapi import FastAPI

        from stt.main import lifespan

        with (
            patch("stt.main.initialize_redis", new_callable=AsyncMock),
            patch("stt.main.initialize_minio", new_callable=AsyncMock),
            patch("stt.main.initialize_streaming", new_callable=AsyncMock),
            patch("stt.main.shutdown_streaming", new_callable=AsyncMock),
            patch("stt.main._configure_torch_threading"),
            patch("stt.main.close_redis", new_callable=AsyncMock),
            patch("stt.main.close_minio", new_callable=AsyncMock),
            patch("stt.main.settings"),
            patch.object(inference_attempts, "start_attempt_emitter") as start,
            patch.object(inference_attempts, "shutdown_attempt_emitter") as stop,
        ):
            async with lifespan(FastAPI()):
                start.assert_called_once()
                stop.assert_not_called()
            stop.assert_called_once()
