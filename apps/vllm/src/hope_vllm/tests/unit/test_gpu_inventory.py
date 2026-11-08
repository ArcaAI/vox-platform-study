"""TASK-1165 C-3 (lane I): the replica's GPU facts from NVML, pynvml faked."""

from __future__ import annotations

import sys
import types
from typing import Any

import pytest

from hope_vllm.core.gpu_inventory import GpuInventory

MIB = 2**20


class FakeNvml(types.ModuleType):
    """A fake `pynvml` with N devices; counts memory reads, can be told to fail."""

    def __init__(self, devices: list[tuple[str, str]], *, fail: bool = False) -> None:
        super().__init__("pynvml")
        self.devices = devices  # (uuid, name) by physical index
        self.fail = fail
        self.used = 5006 * MIB
        self.total = 16380 * MIB
        self.mem_reads = 0
        self.inits = 0

    def nvmlInit(self) -> None:  # noqa: N802 - mirrors pynvml
        self.inits += 1
        if self.fail:
            raise RuntimeError("NVML Shared Library Not Found")

    def nvmlShutdown(self) -> None:  # noqa: N802
        pass

    def nvmlDeviceGetCount(self) -> int:  # noqa: N802
        return len(self.devices)

    def nvmlDeviceGetHandleByIndex(self, index: int) -> int:  # noqa: N802
        if not 0 <= index < len(self.devices):
            raise RuntimeError("Invalid Argument")
        return index

    def nvmlDeviceGetUUID(self, handle: int) -> str:  # noqa: N802
        return self.devices[handle][0]

    def nvmlDeviceGetName(self, handle: int) -> str:  # noqa: N802
        return self.devices[handle][1]

    def nvmlDeviceGetMemoryInfo(self, handle: int) -> Any:  # noqa: N802
        self.mem_reads += 1
        return types.SimpleNamespace(total=self.total, used=self.used, free=self.total - self.used)


DEVICES = [
    ("GPU-aaaa0000-0000-0000-0000-000000000000", "NVIDIA A"),
    ("GPU-be50f6fc-0000-0000-0000-000000000000", "NVIDIA RTX 2000 Ada Generation"),
]


@pytest.fixture
def nvml(monkeypatch: pytest.MonkeyPatch) -> FakeNvml:
    fake = FakeNvml(DEVICES)
    monkeypatch.setitem(sys.modules, "pynvml", fake)
    monkeypatch.delenv("CUDA_VISIBLE_DEVICES", raising=False)
    monkeypatch.delenv("CUDA_DEVICE_ORDER", raising=False)
    return fake


def test_unset_visible_devices_reports_physical_device_0(nvml: FakeNvml) -> None:
    gpu = GpuInventory().read()
    assert gpu == {
        "index": 0,
        "uuid": DEVICES[0][0],
        "name": "NVIDIA A",
        "total_mib": 16380,
        "used_mib": 5006,
        "free_mib": 11374,
    }


def test_an_index_list_maps_ordinal_0_to_the_first_physical_index(
    nvml: FakeNvml, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("CUDA_DEVICE_ORDER", "PCI_BUS_ID")
    monkeypatch.setenv("CUDA_VISIBLE_DEVICES", "1,0")
    gpu = GpuInventory().read()
    assert gpu is not None
    assert gpu["index"] == 1
    assert gpu["uuid"] == DEVICES[1][0]


def test_a_uuid_list_maps_to_the_physical_index_of_that_uuid(
    nvml: FakeNvml, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("CUDA_VISIBLE_DEVICES", f"{DEVICES[1][0]},{DEVICES[0][0]}")
    gpu = GpuInventory().read()
    assert gpu is not None
    assert (gpu["index"], gpu["uuid"]) == (1, DEVICES[1][0])


def test_an_unknown_uuid_is_none(nvml: FakeNvml, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("CUDA_VISIBLE_DEVICES", "GPU-nope")
    assert GpuInventory().read() is None


def test_memory_is_read_fresh_each_call_and_static_facts_are_cached(nvml: FakeNvml) -> None:
    inventory = GpuInventory()
    first = inventory.read()
    nvml.used = 6000 * MIB
    second = inventory.read()
    assert first is not None and second is not None
    assert (first["used_mib"], second["used_mib"]) == (5006, 6000)
    assert second["free_mib"] == 16380 - 6000
    assert nvml.mem_reads == 2


def test_nvml_unavailable_is_none_logged_once_and_never_raises(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setitem(sys.modules, "pynvml", FakeNvml(DEVICES, fail=True))
    warnings: list[str] = []
    monkeypatch.setattr(
        "hope_vllm.core.gpu_inventory.logger.warning", lambda event, **_: warnings.append(event)
    )
    inventory = GpuInventory()
    assert inventory.read() is None
    assert inventory.read() is None
    assert warnings == ["vllm.gpu_inventory.unavailable"]


def test_a_missing_pynvml_is_none(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setitem(sys.modules, "pynvml", None)  # import raises ImportError
    assert GpuInventory().read() is None
