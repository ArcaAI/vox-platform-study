"""Admission of a live-marked generation: its reserved permit first, idle user capacity second.

The live lane reserves `lmStudio.serving.liveLaneSlots` permits so a live flush never queues
behind finalize / pre-summary work. A reserve is a floor, not a ceiling: when every live permit
is held (several concurrent consultations flushing at once) a live generation BORROWS an idle
user-lane permit rather than waiting while user capacity sits unused, and when both lanes are
full it waits on both, jumping ahead of queued user-lane work on the user semaphore. The user
lane never borrows live permits, so the reserve still holds against batch work.

A permit is a decode SLOT, not context. LM Studio serves a model with one KV cache shared by all
of its slots, so borrowing is also bounded by context: a live generation borrows only while the
estimated prompts of the live generations in flight, its own included, stay within
`lmStudio.serving.liveLaneContextTokens` (`LiveContextLedger`). The reserved live permits are
never gated — they are the floor the platform admin sized.
"""

from __future__ import annotations

import asyncio
import contextlib

from text.services.resizable_semaphore import ResizableSemaphore


def estimated_prompt_tokens(prompt: str, system_prompt: str | None) -> int:
    """The platform's conservative token estimate of a request's prompt: ``ceil(utf8 bytes / 2)``.

    The same rule, and so the same unit, as the gateway's realtime prompt budget
    (`agentic.context.realtimePrompt.maxTokens`); it only ever over-counts.
    """
    size = len(prompt.encode("utf-8")) + len((system_prompt or "").encode("utf-8"))
    return -(-size // 2)


class LiveContextLedger:
    """The estimated prompt tokens the live generations in flight hold, against a limit.

    ``limit`` is ``lmStudio.serving.liveLaneContextTokens`` (served as
    ``lmStudioServing.liveLaneContextTokens``); ``None`` until the control plane answers, which
    admits anything — the behaviour before this limit existed.
    """

    def __init__(self, limit: int | None = None) -> None:
        self.limit = limit
        self.held = 0

    def fits(self, tokens: int) -> bool:
        return self.limit is None or self.held + tokens <= self.limit

    def hold(self, tokens: int) -> None:
        self.held += tokens

    def release(self, tokens: int) -> None:
        self.held = max(0, self.held - tokens)


async def acquire_live_permit(
    live: ResizableSemaphore,
    user: ResizableSemaphore | None,
    timeout: float,
    *,
    may_borrow: bool = True,
) -> ResizableSemaphore:
    """Take one permit for a live generation and return the semaphore it came from.

    ``may_borrow=False`` (the live prompts in flight would not fit the live context with this
    one) waits on the live lane only, even with a user permit free. The caller releases exactly
    the returned semaphore. Raises ``TimeoutError`` after ``timeout`` seconds with no permit
    taken (nothing is left held or queued).
    """
    if live.try_acquire():
        return live
    if user is None or user is live or not may_borrow:
        await asyncio.wait_for(live.acquire(), timeout=timeout)
        return live
    if user.try_acquire():
        return user

    tasks = {
        asyncio.ensure_future(live.acquire()): live,
        asyncio.ensure_future(user.acquire(priority=True)): user,
    }
    try:
        done, _ = await asyncio.wait(tasks, timeout=timeout, return_when=asyncio.FIRST_COMPLETED)
    except BaseException:
        await _settle(tasks, keep=None)
        raise
    winner = next((task for task in tasks if task in done and not task.exception()), None)
    await _settle(tasks, keep=winner)
    if winner is None:
        raise TimeoutError("no live-lane or user-lane permit within the queue wait")
    return tasks[winner]


async def _settle(
    tasks: dict[asyncio.Future[None], ResizableSemaphore], keep: asyncio.Future[None] | None
) -> None:
    """Cancel every losing acquire; give back any permit a loser took in the same tick."""
    for task, semaphore in tasks.items():
        if task is keep:
            continue
        if not task.done():
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task
        if task.done() and not task.cancelled() and task.exception() is None:
            semaphore.release()
