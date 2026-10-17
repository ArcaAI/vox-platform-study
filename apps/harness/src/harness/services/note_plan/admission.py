"""TASK-1069 P-11 — how many notes one harness worker generates at once.

``notePlan.parallel.maxConcurrentNotes`` (platform setting, served on the harness pull snapshot;
0 / unset = no limit). The semaphore itself is the LLM governor's
(:func:`harness.core.llm_concurrency.note_admission`); this module reads the limit.
"""

from __future__ import annotations

from typing import Any

from harness.core.effective_config import get_effective_config_client

#: Mirrors ``NOTE_PARALLEL_MAX_CONCURRENT_NOTES_KEY`` (``consumedBy: ['harness']``).
MAX_CONCURRENT_NOTES_KEY = "notePlan.parallel.maxConcurrentNotes"


async def _platform_setting(key: str) -> Any:
    return (await get_effective_config_client().get()).setting(key)


async def note_admission_limit() -> int | None:
    """The worker's note limit, or ``None`` for no limit (unset, 0, unreadable, malformed)."""
    try:
        value = await _platform_setting(MAX_CONCURRENT_NOTES_KEY)
    except Exception:  # noqa: BLE001 — an unreadable control plane admits as before (no limit)
        return None
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        return None
    return value
