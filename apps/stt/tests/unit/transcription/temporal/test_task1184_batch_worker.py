"""TASK-1184 W5 — the batch worker process: queue, slot supplier, heartbeat bound, shutdown."""

from __future__ import annotations

import asyncio
import signal
from datetime import timedelta
from unittest.mock import AsyncMock, patch

import pytest
from temporalio.testing import WorkflowEnvironment
from temporalio.worker import FixedSizeSlotSupplier

from stt.transcription.temporal import worker as batch_worker
from stt.transcription.temporal.client import TemporalBatchSettings


def _settings(**overrides) -> TemporalBatchSettings:
    return TemporalBatchSettings(
        pool="a6000",
        payload_encryption=False,
        DEPLOYMENT_ENVIRONMENT="test",
        **overrides,
    )


class TestCapacity:
    async def test_slots_come_from_the_measured_control_plane_value(self):
        with patch.object(batch_worker, "resolve_worker_concurrency", AsyncMock(return_value=3)):
            assert await batch_worker.resolve_job_capacity(bootstrap=8) == 3

    async def test_a_nonsense_control_plane_value_never_yields_zero_slots(self):
        with patch.object(batch_worker, "resolve_worker_concurrency", AsyncMock(return_value=0)):
            assert await batch_worker.resolve_job_capacity(bootstrap=2) == 1


class TestBuildWorker:
    async def test_polls_the_pool_queue_with_a_fixed_slot_supplier(self):
        async with await WorkflowEnvironment.start_time_skipping() as env:
            # Run it (and so shut it down) inside the env: a built-but-never-run worker keeps
            # its pollers retrying against a server that is gone.
            async with batch_worker.build_worker(
                env.client, _settings(), capacity=3, graceful_shutdown_seconds=45
            ) as worker:
                config = worker.config()

        assert worker.task_queue == "stt-batch-a6000"
        tuner = config["tuner"]
        activity_slots = tuner.activity_slot_supplier
        assert isinstance(activity_slots, FixedSizeSlotSupplier)
        assert activity_slots.num_slots == 3
        # The checkpoint must reach the server at the same ≤ 10 s cadence it is sent.
        assert config["max_heartbeat_throttle_interval"] <= timedelta(seconds=10)
        assert config["graceful_shutdown_timeout"] == timedelta(seconds=45)
        names = {getattr(a, "__temporal_activity_definition").name for a in config["activities"]}
        # `report_batch_job_failed` (lab E-17 T0): the workflow's terminal failure report.
        assert names == {
            "transcribe_audio",
            "resolve_batch_activity_timeouts",
            "report_batch_job_failed",
        }


class TestShutdown:
    async def test_sigterm_shuts_the_worker_down_gracefully(self):
        async with await WorkflowEnvironment.start_time_skipping() as env:
            worker = batch_worker.build_worker(env.client, _settings(), capacity=1)
            stop = asyncio.Event()
            run = asyncio.create_task(batch_worker.run_until_signalled(worker, stop))
            await asyncio.sleep(0.1)
            batch_worker.request_shutdown(stop, signal.SIGTERM)
            await asyncio.wait_for(run, timeout=10)

        assert worker.is_shutdown

    def test_refuses_to_start_unencrypted_in_a_deployed_environment(self):
        with pytest.raises(batch_worker.PayloadEncryptionConfigError):
            batch_worker.build_data_converter(
                TemporalBatchSettings(
                    payload_encryption=False, DEPLOYMENT_ENVIRONMENT="production"
                ),
                None,
            )
