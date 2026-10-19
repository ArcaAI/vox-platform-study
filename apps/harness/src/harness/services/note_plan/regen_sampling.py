"""TASK-1078 — a regenerate must be able to produce a different note.

e2e r7 L3: a superseding run sent the first run's prompt at temperature 0, so a deterministic local
model reproduced the note byte for byte and the clinician saw "The note is unchanged" on every
Regenerate. A SUPERSEDING run (the gateway's regenerate / re-finalise, ``supersede: true``) samples at
no less than the platform floor ``notePlan.regenerate.temperatureFloor``; a first run is untouched.

| platform value | floor |
|---|---|
| a number in ``(0, 2]`` | that number |
| ``0`` | none — the variation is off, the assembled temperature is sent unchanged |
| unset, unreadable, malformed | :data:`DEFAULT_REGENERATE_TEMPERATURE_FLOOR`, the descriptor's default |

The value is configuration (``global-kv``, served on the harness pull snapshot like
``notePlan.parallel.maxConcurrentNotes``); the constant below only MIRRORS the descriptor's default
so an unreadable control plane still lets a regenerate differ.
"""

from __future__ import annotations

from typing import Any

from harness.core.effective_config import get_effective_config_client

#: Mirrors the gateway descriptor key (``consumedBy: ['harness']``).
REGENERATE_TEMPERATURE_FLOOR_KEY = "notePlan.regenerate.temperatureFloor"
#: Mirrors the descriptor's ``default`` (TASK-1079 R1, owner-approved: was 0.3).
DEFAULT_REGENERATE_TEMPERATURE_FLOOR = 0.15
_MAX_TEMPERATURE = 2.0


async def _platform_setting(key: str) -> Any:
    return (await get_effective_config_client().get()).setting(key)


async def regenerate_temperature(current: Any) -> Any:
    """The temperature a superseding run's note calls send: ``current`` raised to the floor."""
    try:
        value = await _platform_setting(REGENERATE_TEMPERATURE_FLOOR_KEY)
    except Exception:  # noqa: BLE001 — an unreadable control plane uses the descriptor default
        value = None
    if (
        isinstance(value, bool)
        or not isinstance(value, int | float)
        or not (0 <= value <= _MAX_TEMPERATURE)
    ):
        floor = DEFAULT_REGENERATE_TEMPERATURE_FLOOR
    else:
        floor = float(value)
    if floor == 0:
        return current
    if isinstance(current, int | float) and not isinstance(current, bool) and current >= floor:
        return current
    return floor


#: TASK-1079 N2-A — mirrors the gateway descriptor key (``consumedBy: ['harness']``).
REGENERATE_TOP_P_KEY = "notePlan.regenerate.topP"
#: Mirrors the descriptor's ``default`` (TASK-1079 R2, owner-approved: was 1, off). 1 is OFF.
DEFAULT_REGENERATE_TOP_P = 0.8


async def regenerate_top_p(current: Any) -> Any:
    """The top-p a superseding run's SECTION calls send: ``current`` capped at the platform ceiling.

    e2e r8: at the temperature floor the small local model drifted into low-probability content (a
    greeting, LaTeX, "Not discussed"); a nucleus ceiling cuts that tail while the wording can still
    differ. Like the floor, an unset, malformed or unreadable value reads
    :data:`DEFAULT_REGENERATE_TOP_P`; an explicit 1 turns the ceiling OFF (``current`` unchanged). A
    lower ``current`` is kept; an absent one (the platform default applies in apps/text) is capped.
    """
    try:
        value = await _platform_setting(REGENERATE_TOP_P_KEY)
    except Exception:  # noqa: BLE001 — an unreadable control plane uses the descriptor default
        value = None
    if isinstance(value, bool) or not isinstance(value, int | float) or not (0 < value <= 1):
        ceiling = float(DEFAULT_REGENERATE_TOP_P)
    else:
        ceiling = float(value)
    if ceiling >= 1:
        return current
    if isinstance(current, int | float) and not isinstance(current, bool) and current <= ceiling:
        return current
    return ceiling
