"""TASK-1184 W4 (#89 comment, W-30) — an RTX 6000 Ada gets its own execution profile.

Its session capacity is CONFIGURATION, never a literal tied to the GPU name
(`docs/architecture/vllm-whisper-serving.md` W-30): no measurement exists yet, so
the profile takes the governed override ``stt.streaming.maxConcurrent`` and, until
one is written, the smallest single-GPU CUDA profile's capacity as an unmeasured
floor, labelled ``capacity_source="unmeasured-floor"`` so it is visible.
"""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import patch

import pytest

from stt.streaming import execution_profile as ep

ADA = "NVIDIA RTX 6000 Ada Generation"


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        (ADA, True),
        ("nvidia rtx 6000 ada generation", True),
        ("NVIDIA RTX A6000", False),  # Ampere, a different card
        ("Quadro RTX 6000", False),  # Turing
        ("NVIDIA A100-SXM4-80GB", False),
        ("", False),
    ],
)
def test_the_card_is_recognised_by_name(name, expected):
    assert ep._is_rtx_6000_ada(name) is expected


def test_without_a_measurement_the_capacity_is_the_labelled_floor():
    profile = ep._build_rtx_6000_ada_profile(1, 47.5, ADA)

    floor = ep._build_rtx_a2000_profile("floor", 16.0).max_concurrent_streams
    assert profile.max_concurrent_streams == floor
    assert profile.capacity_source == "unmeasured-floor"
    assert profile.device_name == ADA
    assert profile.asr_device == "cuda:0"


def test_the_governed_override_sets_the_capacity_and_says_so():
    profile = ep._build_rtx_6000_ada_profile(1, 47.5, ADA)
    settings = SimpleNamespace(streaming_max_concurrent=48, streaming_max_batch_size=0)

    overridden = ep._apply_settings_overrides(profile, settings)

    assert overridden.max_concurrent_streams == 48
    assert overridden.capacity_source == "override"


def _detect(name: str, vram: float, override: int = 0):
    settings = SimpleNamespace(streaming_max_concurrent=override, streaming_max_batch_size=0)
    with (
        patch.object(ep, "detect_platform", return_value=ep.PlatformType.CUDA),
        patch.object(ep, "_get_cuda_gpu_count", return_value=1),
        patch.object(ep, "_get_total_cuda_vram_gb", return_value=vram),
        patch.object(ep, "_get_cuda_vram_gb", return_value=vram),
        patch.object(ep, "_get_cuda_device_name", return_value=name),
        patch.object(ep, "get_settings", return_value=settings),
    ):
        return ep.detect_execution_profile()


def test_detection_selects_the_ada_profile_before_the_high_vram_branch():
    # 47.5 GiB would otherwise land in the A100/H100 branch and claim its 100 streams.
    profile = _detect(ADA, 47.5)

    assert profile.capacity_source == "unmeasured-floor"
    assert profile.max_concurrent_streams != 100


def test_detection_applies_the_override_to_the_ada_profile():
    profile = _detect(ADA, 47.5, override=64)

    assert (profile.max_concurrent_streams, profile.capacity_source) == (64, "override")


def test_other_profiles_keep_their_capacity_source_profile():
    profile = _detect("NVIDIA A100-SXM4-80GB", 80.0)

    assert profile.capacity_source == "profile"
