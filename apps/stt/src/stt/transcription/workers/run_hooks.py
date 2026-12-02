"""Engine hooks into the shared batch job body (TASK-1184 W5).

``_transcribe_file_impl`` is the ONE job body. The Dramatiq actor calls it with no
hooks, which is the behaviour from before TASK-1184, unchanged. The Temporal activity
passes a :class:`BatchRunHooks` to:

- name the worker per attempt (a retry then reclaims, bounded by ``stt.batch.maxReclaims``);
- record checkpoints (stage + decode-chunk offset), which the activity heartbeats;
- read back the decode chunks a killed attempt finished (``decode_memo``), never re-decoding them;
- stop the decode loop at the next chunk boundary when the activity is cancelled;
- not re-publish the chunk events of chunks that were read back;
- raise its own non-retryable error where the actor raised ``SkipMessage``.

Nothing here imports ``temporalio``, so the Dramatiq worker never loads it.
"""

from __future__ import annotations

import threading
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from ..decode_memo import DecodeMemo

#: Why the attempt is being stopped.
STOP_CANCELLED = "cancelled"  # the job was cancelled: mark CANCELLED, never retry
STOP_SHUTDOWN = "shutdown"  # the worker is shutting down: leave the job for a retry


class AttemptInterrupted(BaseException):  # noqa: N818 — a control-flow signal, like CancelledError
    """The worker is shutting down mid-decode.

    A ``BaseException`` on purpose: the job body's ``except Exception`` branches would
    otherwise fail the job as ``INTERNAL_ERROR``. Only its ``finally`` runs, and the
    next attempt resumes from the last checkpoint.
    """


@dataclass
class BatchRunHooks:
    worker_id: str | None = None
    #: The attempt's decode checkpoints; its ``completed`` count is the heartbeat's chunk offset.
    decode_memo: DecodeMemo | None = None
    #: ``(stage, chunk_offset)``. Called on the job's event loop.
    on_checkpoint: Callable[[str, int], None] | None = None
    #: Builds the error raised where the Dramatiq actor raised ``SkipMessage``.
    #: Arguments: the skip type (``NOT_FOUND`` …) and the original exception.
    skip: Callable[[str, BaseException], BaseException] | None = None
    #: Set by the job body when the gateway refused the claim as terminal.
    duplicate: bool = False
    _stop: threading.Event = field(default_factory=threading.Event)
    _stop_reason: str | None = None

    # -- stop ---------------------------------------------------------------

    def request_stop(self, reason: str) -> None:
        self._stop_reason = reason
        self._stop.set()

    @property
    def stop_reason(self) -> str | None:
        return self._stop_reason if self._stop.is_set() else None

    # -- checkpoints --------------------------------------------------------

    @property
    def chunk_offset(self) -> int:
        """Decode chunks known finished: never below what this attempt inherited.

        An attempt that dies before re-reaching its inherited offset must still hand the next
        attempt that offset, or the next attempt would re-decode chunks already saved.
        """
        memo = self.decode_memo
        return max(memo.completed, memo.resume_before) if memo is not None else 0

    def checkpoint(self, stage: str) -> None:
        if self.on_checkpoint is not None:
            self.on_checkpoint(stage, self.chunk_offset)

    def should_publish_chunk(self) -> bool:
        """False for a chunk read back from a previous attempt: its event was already sent."""
        return not (self.decode_memo is not None and self.decode_memo.replaying)
