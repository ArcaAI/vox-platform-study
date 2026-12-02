"""TASK-1188 H5 — a tenant's own self-hosted TTS endpoint records the platform's CPU, never a GPU."""

from __future__ import annotations

import pytest

from tts.routing.attempt_meter import compute_fields


@pytest.mark.parametrize("device", ["cuda", "cuda:0", "mps", "cpu", None])
def test_a_tenant_endpoint_records_only_the_platforms_cpu(device: str | None) -> None:
    assert compute_fields("tenant", "local", device, 2.0) == {
        "cpu_seconds": 2.0,
        "cpu_source": "apportioned",
    }


def test_a_tenant_funded_cloud_vendor_still_claims_nothing() -> None:
    assert compute_fields("tenant", "cloud", "cuda", 2.0) == {}
