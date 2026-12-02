"""TASK-1188 H5 / P3-OD-1 — a BYO self-hosted call records the platform's CPU, never a GPU."""

from __future__ import annotations

import math

import pytest

from hope_obs.inference_attempt import is_byo_self_hosted, platform_cpu_fields


class TestIsByoSelfHosted:
    def test_tenant_funded_local_endpoint_is_byo_self_hosted(self) -> None:
        assert is_byo_self_hosted(funding_tier="tenant", locality="local") is True

    @pytest.mark.parametrize(
        ("funding_tier", "locality"),
        [("platform", "local"), ("tenant", "cloud"), ("platform", "cloud"), (None, "local")],
    )
    def test_anything_else_is_not(self, funding_tier: str | None, locality: str) -> None:
        assert is_byo_self_hosted(funding_tier=funding_tier, locality=locality) is False


class TestPlatformCpuFields:
    def test_seconds_become_an_apportioned_cpu_figure_and_no_gpu(self) -> None:
        fields = platform_cpu_fields(1.25)
        assert fields == {"cpu_seconds": 1.25, "cpu_source": "apportioned"}
        assert "gpu_seconds" not in fields

    @pytest.mark.parametrize("seconds", [None, -0.5, math.nan, math.inf])
    def test_an_unmeasured_reading_records_nothing(self, seconds: float | None) -> None:
        assert platform_cpu_fields(seconds) == {}
