"""Chunk-level decode checkpoints for batch jobs (TASK-1184 W5).

Every ASR decode call of a batch job goes through :class:`EngineDecodeMemo.run`, which numbers
it (a deterministic index within the job's decode loop). Each finished chunk's raw result is
saved under ``<engine runtime key>/<index>-<first sample>-<last sample>``: idempotent by job id
(the store is per job) + engine + chunk + the exact audio span. A retried attempt starts with
``resume_before`` = the last checkpointed chunk count (the activity's heartbeat) and reads those
chunks back instead of decoding them. It then keeps reading past that offset until the first
miss (``probe``), because a killed attempt saves chunks after its last heartbeat reached the
server. From the first miss on it decodes. A first attempt never reads storage.

What is NOT checkpointed: inline diarization. A resumed chunk is replayed through the same loop,
so speaker embedding re-runs on its audio and the tracker state rebuilds exactly. Embeddings are
biometric PHI and are never persisted here. Only ASR decode, the expensive part, is skipped.

Safety: a missing, unreadable or mismatched checkpoint is a MISS and the chunk is decoded. A
failed save is logged and ignored. Neither can produce a wrong transcript, only a re-decode.
"""

from __future__ import annotations

import dataclasses
import json
from collections.abc import Awaitable, Callable
from typing import Any, Protocol

from hope_obs import get_logger

from .dto import RawTranscription

logger = get_logger(__name__)

CHECKPOINT_VERSION = 1


class DecodeCheckpointStore(Protocol):
    """Per-job storage of decode checkpoints (object storage in production)."""

    async def load(self, name: str) -> dict[str, Any] | None: ...

    async def save(self, name: str, payload: dict[str, Any]) -> None: ...

    async def discard(self) -> None: ...


def raw_to_dict(raw: RawTranscription) -> dict[str, Any]:
    data = dataclasses.asdict(dataclasses.replace(raw, model_output=None))
    try:
        json.dumps(raw.model_output)
        data["model_output"] = raw.model_output
    except (TypeError, ValueError):
        data["model_output"] = None  # a tensor or other engine object: debugging only
    return data


def raw_from_dict(data: dict[str, Any]) -> RawTranscription:
    names = {f.name for f in dataclasses.fields(RawTranscription)}
    return RawTranscription(**{k: v for k, v in data.items() if k in names})


class DecodeMemo:
    """One attempt's decode memo. ``completed`` is what the activity heartbeats."""

    def __init__(
        self,
        store: DecodeCheckpointStore,
        *,
        resume_before: int = 0,
        probe: bool | None = None,
        on_progress: Callable[[int], None] | None = None,
    ) -> None:
        self._store = store
        self.resume_before = max(0, resume_before)
        #: Read saved results past ``resume_before`` until the first miss (a retry only).
        self._probing = self.resume_before > 0 if probe is None else probe
        self._on_progress = on_progress
        #: Highest finished chunk index + 1 (decoded or read back).
        self.completed = 0
        self.decoded = 0
        self.reused = 0
        #: Whether the most recent chunk was read back rather than decoded.
        self.replaying = False

    def set_progress_listener(self, listener: Callable[[int], None] | None) -> None:
        self._on_progress = listener

    def for_engine(self, runtime_key: str) -> EngineDecodeMemo:
        """A fresh decode sequence for one engine (the primary, or one fallback)."""
        return EngineDecodeMemo(self, runtime_key)

    async def discard(self) -> None:
        """Delete the job's checkpoints (transcript text) once the job has an outcome."""
        try:
            await self._store.discard()
        except Exception as exc:  # noqa: BLE001 — cleanup never fails a finished job
            logger.warning(
                "stt.batch.decode_checkpoints_discard_failed", error_type=type(exc).__name__
            )

    async def _load(self, name: str, bounds: tuple[int, int]) -> RawTranscription | None:
        try:
            payload = await self._store.load(name)
        except Exception as exc:  # noqa: BLE001 — a miss, never a failure
            logger.warning("stt.batch.decode_checkpoint_unreadable", error_type=type(exc).__name__)
            return None
        if not isinstance(payload, dict) or payload.get("v") != CHECKPOINT_VERSION:
            return None
        if list(payload.get("bounds") or []) != [bounds[0], bounds[1]]:
            return None
        raw = payload.get("raw")
        return raw_from_dict(raw) if isinstance(raw, dict) else None

    async def _save(self, name: str, bounds: tuple[int, int], raw: RawTranscription) -> None:
        try:
            await self._store.save(
                name,
                {
                    "v": CHECKPOINT_VERSION,
                    "bounds": [bounds[0], bounds[1]],
                    "raw": raw_to_dict(raw),
                },
            )
        except Exception as exc:  # noqa: BLE001 — the result is still used; a retry re-decodes
            logger.warning("stt.batch.decode_checkpoint_save_failed", error_type=type(exc).__name__)

    def _finished(self, index: int, *, replayed: bool) -> None:
        self.replaying = replayed
        self.completed = max(self.completed, index + 1)
        if self._on_progress is not None:
            self._on_progress(self.completed)


class EngineDecodeMemo:
    """The decode sequence of one engine within one attempt."""

    def __init__(self, memo: DecodeMemo, runtime_key: str) -> None:
        self._memo = memo
        self._runtime_key = runtime_key
        self._next = 0

    async def run(
        self, bounds: tuple[int, int], decode: Callable[[], Awaitable[RawTranscription]]
    ) -> RawTranscription:
        """Read chunk ``bounds`` back if a previous attempt finished it, else decode and save it."""
        index = self._next
        self._next += 1
        name = f"{self._runtime_key}/{index:06d}-{bounds[0]}-{bounds[1]}"
        memo = self._memo
        if index < memo.resume_before or memo._probing:
            cached = await memo._load(name, bounds)
            if cached is not None:
                memo.reused += 1
                memo._finished(index, replayed=True)
                return cached
            if index >= memo.resume_before:
                memo._probing = False  # past the checkpoint and nothing saved: decode from here
        memo.replaying = False
        raw = await decode()
        memo.decoded += 1
        await memo._save(name, bounds, raw)
        memo._finished(index, replayed=False)
        return raw


class BlobDecodeCheckpointStore:
    """Decode checkpoints for ONE job in the tenant's audio bucket (``blob_service``)."""

    def __init__(self, blob_service: Any, *, tenant_id: str, job_id: str) -> None:
        self._blob = blob_service
        self._tenant_id = tenant_id
        self._job_id = job_id

    async def load(self, name: str) -> dict[str, Any] | None:
        data = await self._blob.download_decode_checkpoint(self._tenant_id, self._job_id, name)
        if data is None:
            return None
        payload = json.loads(data)
        return payload if isinstance(payload, dict) else None

    async def save(self, name: str, payload: dict[str, Any]) -> None:
        await self._blob.upload_decode_checkpoint(
            self._tenant_id, self._job_id, name, json.dumps(payload).encode("utf-8")
        )

    async def discard(self) -> None:
        await self._blob.delete_decode_checkpoints(self._tenant_id, self._job_id)
