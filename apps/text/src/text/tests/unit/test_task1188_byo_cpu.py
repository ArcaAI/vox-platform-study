"""TASK-1188 H5 — a call to a tenant's own self-hosted endpoint records the platform's CPU.

The tenant's hardware ran the model, so the row never claims a GPU figure; what the platform spent
is this service's wall clock on the call, labelled ``apportioned`` like every other occupancy. A
platform engine stays ``unavailable`` here (the gateway labels it at ingest, OD-13).
"""

from __future__ import annotations

from typing import Any

import pytest
from hope_obs.inference_attempt import InferenceAttempt

from text.core import inference_attempts
from text.tests.unit.test_task1150_inference_attempts import _app, _post, _Provider


@pytest.fixture
def rows(monkeypatch: pytest.MonkeyPatch) -> list[InferenceAttempt]:
    captured: list[InferenceAttempt] = []
    monkeypatch.setattr(inference_attempts, "record_attempt", captured.append)
    return captured


def _tenant_endpoint(**extra: Any) -> dict[str, Any]:
    return {
        "provider": "openai-compatible",
        "provider_overrides": {
            "openai-compatible": {
                "api_key": "k",
                "base_url": "https://llm.example.org:8443/v1",
                "connection_id": "conn-1",
                "funding": "tenant",
            }
        },
        "provider_locality": {"openai-compatible": "local"},
        **extra,
    }


async def test_a_tenant_endpoint_records_platform_cpu_and_no_gpu(
    rows: list[InferenceAttempt],
) -> None:
    response = await _post(_app(_Provider()), **_tenant_endpoint())

    assert response.status_code == 200
    row = rows[0]
    assert row.cpu_source == "apportioned"
    assert row.cpu_seconds is not None and row.cpu_seconds >= 0
    assert row.cpu_seconds == pytest.approx(row.total_ms / 1000, abs=0.002)
    assert (row.gpu_seconds, row.gpu_source) == (None, "unavailable")


async def test_a_platform_engine_still_claims_nothing(rows: list[InferenceAttempt]) -> None:
    await _post(_app(_Provider()))
    assert (rows[0].cpu_source, rows[0].gpu_source) == ("unavailable", "unavailable")
