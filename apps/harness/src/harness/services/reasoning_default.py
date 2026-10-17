"""The platform reasoning default for the harness's own Text calls (TASK-1069).

The gateway applies ``text.reasoning.defaultEffort`` on every path where an agent authored no
reasoning posture (``textReasoningPlatformPosture`` in
``packages/applications/.../text-reasoning.descriptors.ts``). The harness calls Text itself — the
governed note-plan finalizer, the no-plan ``core.agent`` generation, the ``harness-doc`` note-plan
activity — so it applies the same rule: an agent's own block wins outright; otherwise the platform
value, served on the harness's pull snapshot, is rendered into the one posture the wire carries.

| platform value | posture |
|---|---|
| ``minimal`` (default), unset, unresolvable, unknown | ``{"enabled": False}`` — the platform's OFF |
| ``low`` / ``medium`` / ``high`` | ``{"enabled": True, "effort": <value>}`` |
| ``engine-default`` | ``None`` — nothing is sent, the engine decides |

A control plane that cannot be read leaves reasoning OFF: that is the descriptor's own default and
the directive's posture, never a reason to let an unprofiled model think unasked.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from harness.core.effective_config import get_effective_config_client

#: Mirrors ``TEXT_REASONING_DEFAULT_EFFORT_KEY`` (served to harness via ``consumedBy``).
PLATFORM_REASONING_DEFAULT_KEY = "text.reasoning.defaultEffort"
_EFFORTS = frozenset({"low", "medium", "high"})
_ENGINE_DEFAULT = "engine-default"


def platform_reasoning_posture(value: Any) -> dict[str, Any] | None:
    """The wire posture for one platform value (see the module table)."""
    if value == _ENGINE_DEFAULT:
        return None
    if isinstance(value, str) and value in _EFFORTS:
        return {"enabled": True, "effort": value}
    return {"enabled": False}


async def _platform_setting(key: str) -> Any:
    return (await get_effective_config_client().get()).setting(key)


async def effective_reasoning(own: Mapping[str, Any] | None) -> dict[str, Any] | None:
    """The agent's own posture when it authored one, else the platform default's."""
    if isinstance(own, Mapping) and own:
        return dict(own)
    try:
        value = await _platform_setting(PLATFORM_REASONING_DEFAULT_KEY)
    except Exception:  # noqa: BLE001 — an unreadable control plane leaves reasoning OFF
        value = None
    return platform_reasoning_posture(value)
