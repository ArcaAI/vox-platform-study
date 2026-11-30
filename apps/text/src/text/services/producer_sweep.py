"""TASK-1184 W8 F5 — fail lost producers even when nobody is reading.

F4 gave each generation a producer lease and one Lua CAS
(:meth:`TaskManager.fail_if_producer_lost`), but only a stream reader's tail ran it.
A generation whose node died with no reader on a surviving pod stayed RUNNING
forever, with no attempt row (lab E-20 node2b, OD-W7-44).

Every text pod therefore sweeps the producer index on a timer and drives each
generation whose lease is gone through that SAME CAS. Pods sweep concurrently; the
CAS makes exactly one of them (or a reader's tail) the winner, and only the winner
writes the ``ProducerLost`` attempt row — :func:`close_lost_producer`, shared with
the tail.
"""

from __future__ import annotations

import asyncio
import contextlib

import structlog

from text.core.metrics import GENERATION_ERRORS, GENERATION_TOTAL
from text.services.attempt_meter import emit_lost_attempt
from text.services.task_manager import PRODUCER_SWEEP_INTERVAL_S, TaskManager

logger = structlog.get_logger(__name__)

#: How many index members one sweep probes at once.
_SWEEP_CONCURRENCY = 50


async def close_lost_producer(task_manager: TaskManager, generation_id: str) -> bool:
    """Run the producer-lost CAS; if this caller won it, close the lost attempt.

    The one place a winner writes the ``ProducerLost`` row and counts the error, for
    the reader's tail and the sweep alike. Returns whether this caller won. Redis
    errors propagate: each caller decides how a failed probe is reported.
    """
    record = await task_manager.fail_if_producer_lost(generation_id)
    if record is None:
        return False
    logger.error("generation.producer_lost", generation_id=generation_id)
    snapshot = record.get("attempt_row")
    if isinstance(snapshot, dict):
        emit_lost_attempt(snapshot)
        common = snapshot.get("common") or {}
        provider, model = str(common.get("provider") or ""), str(common.get("model") or "")
        GENERATION_ERRORS.labels(provider=provider, model=model, error_type="producer_lost").inc()
        GENERATION_TOTAL.labels(provider=provider, model=model, status="failed").inc()
    return True


async def _sweep_one(task_manager: TaskManager, generation_id: str) -> bool:
    if await task_manager.producer_lease_held(generation_id):
        return False
    won = await close_lost_producer(task_manager, generation_id)
    # Lease gone: the generation is over whoever ended it (us, another pod, a tail,
    # or its own terminal status). A live producer raced out here re-indexes itself
    # on its next refresh, and one that never left a record is never failed.
    await task_manager.leave_producer_index(generation_id)
    return won


async def sweep_lost_producers(task_manager: TaskManager) -> int:
    """One pass over the producer index. Returns how many generations THIS pass failed.

    A failure reading the index propagates; a failure on one generation is logged and
    the pass goes on.
    """
    ids = await task_manager.producer_index_ids()
    failed = 0
    for start in range(0, len(ids), _SWEEP_CONCURRENCY):
        page = ids[start : start + _SWEEP_CONCURRENCY]
        results = await asyncio.gather(
            *(_sweep_one(task_manager, generation_id) for generation_id in page),
            return_exceptions=True,
        )
        for generation_id, result in zip(page, results, strict=True):
            if isinstance(result, BaseException):
                logger.warning(
                    "producer_sweep.probe_failed",
                    generation_id=generation_id,
                    error_type=type(result).__name__,
                )
            elif result:
                failed += 1
    return failed


async def run_producer_sweep(
    task_manager: TaskManager, *, interval_s: float = PRODUCER_SWEEP_INTERVAL_S
) -> None:
    """Sweep every ``interval_s`` until cancelled. Never raises on a sweep failure."""
    while True:
        await asyncio.sleep(interval_s)
        try:
            failed = await sweep_lost_producers(task_manager)
        except Exception as exc:  # noqa: BLE001 — a Redis outage must never kill the pod
            logger.warning("producer_sweep.failed", error_type=type(exc).__name__)
            continue
        if failed:
            logger.info("producer_sweep.failed_lost_producers", count=failed)


def start_producer_sweep(task_manager: TaskManager) -> asyncio.Task[None]:
    return asyncio.create_task(run_producer_sweep(task_manager), name="text-producer-sweep")


async def stop_producer_sweep(task: asyncio.Task[None] | None) -> None:
    if task is None:
        return
    task.cancel()
    with contextlib.suppress(asyncio.CancelledError, Exception):
        await task
