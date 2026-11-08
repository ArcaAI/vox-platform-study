"""The GPU this replica runs on, from NVML (TASK-1165 C-3, heartbeat v2).

Inside the process the visible device is CUDA ordinal 0. ``CUDA_VISIBLE_DEVICES`` (a comma
list of physical indices or UUIDs; ``CUDA_DEVICE_ORDER=PCI_BUS_ID`` makes the indices NVML's)
says which physical card that is; unset means physical device 0. The heartbeat reports the
PHYSICAL ``index`` plus the NVML ``uuid`` (the join key with DCGM).

Both variables are read-only process facts, not settings. NVML answers without a CUDA
context (see ``nvml_device_total_gib``). Static facts (index, uuid, name, total) are cached;
used/free are read fresh on every call. Any failure yields ``None`` — logged once, never
raised: a heartbeat may not fail the replica.
"""

from __future__ import annotations

import os
from typing import Any

from hope_obs import get_logger

logger = get_logger(__name__)

_MIB = 2**20


def _text(value: Any) -> str:
    return value.decode() if isinstance(value, bytes) else str(value)


class GpuInventory:
    """``read()`` -> the ``gpu`` object of heartbeat v2, or ``None`` without NVML."""

    def __init__(self) -> None:
        self._static: dict[str, Any] | None = None
        self._warned = False

    def read(self) -> dict[str, Any] | None:
        try:
            return self._read()
        except Exception as exc:  # noqa: BLE001 — NVML missing/failing is a null gpu
            if not self._warned:
                self._warned = True
                logger.warning(
                    "vllm.gpu_inventory.unavailable",
                    error_type=type(exc).__name__,
                    detail="the heartbeat reports gpu: null",
                )
            return None

    def _read(self) -> dict[str, Any]:
        import pynvml

        pynvml.nvmlInit()
        try:
            if self._static is None:
                handle, index = self._resolve(pynvml)
                self._static = {
                    "index": index,
                    "uuid": _text(pynvml.nvmlDeviceGetUUID(handle)),
                    "name": _text(pynvml.nvmlDeviceGetName(handle)),
                }
            index = self._static["index"]
            handle = pynvml.nvmlDeviceGetHandleByIndex(index)
            memory = pynvml.nvmlDeviceGetMemoryInfo(handle)
        finally:
            pynvml.nvmlShutdown()
        return {
            "index": self._static["index"],
            "uuid": self._static["uuid"],
            "name": self._static["name"],
            "total_mib": int(memory.total) // _MIB,
            "used_mib": int(memory.used) // _MIB,
            "free_mib": int(memory.free) // _MIB,
        }

    @staticmethod
    def _resolve(pynvml: Any) -> tuple[Any, int]:
        """The handle and PHYSICAL index of CUDA ordinal 0."""
        visible = os.environ.get("CUDA_VISIBLE_DEVICES", "").strip()
        token = visible.split(",")[0].strip() if visible else "0"
        if token.isdigit():
            index = int(token)
            return pynvml.nvmlDeviceGetHandleByIndex(index), index
        for index in range(int(pynvml.nvmlDeviceGetCount())):  # a UUID (or unique prefix)
            handle = pynvml.nvmlDeviceGetHandleByIndex(index)
            if _text(pynvml.nvmlDeviceGetUUID(handle)).startswith(token):
                return handle, index
        raise LookupError(f"CUDA_VISIBLE_DEVICES entry {token!r} matches no NVML device")
