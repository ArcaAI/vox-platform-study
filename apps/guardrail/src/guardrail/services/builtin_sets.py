"""The built-in guard test sets (TASK-1161 AC-13).

Synthetic and versioned, shipped in the wheel under ``guardrail/builtin_sets``. They exist to make a
draft quick to compare, not to measure it: selection evidence stays TASK-1160's, on its own split,
and nothing here is drawn from that split. Changing a set's cases means a new ``.vN`` file.

Tasks doing the same job across the two kinds of guard model share a set, so an NLP classifier and
an LLM judge can be compared on identical cases.
"""

from __future__ import annotations

import json
from functools import lru_cache
from importlib import resources
from typing import Any, Final

_SET_FILES: Final[dict[str, str]] = {
    "guardrail.safety": "unsafe_content.v1",
    "guardrail.judge.unsafe_content": "unsafe_content.v1",
    "guardrail.injection": "injection.v1",
    "guardrail.judge.injection": "injection.v1",
    "guardrail.pii": "pii.v1",
    "guardrail.pii.spans": "pii.v1",
    "guardrail.judge.clinical_safety": "clinical_safety.v1",
    "guardrail.judge.leakage": "leakage.v1",
    "guardrail.validate": "medical_scope.v1",
}


@lru_cache(maxsize=len(_SET_FILES))
def _read(name: str) -> dict[str, Any]:
    path = resources.files("guardrail").joinpath("builtin_sets", f"{name}.json")
    loaded: dict[str, Any] = json.loads(path.read_text(encoding="utf-8"))
    return loaded


def builtin_set(task_key: str) -> dict[str, Any]:
    """``{version, cases}`` for ``task_key``. Raises ``KeyError`` for a task with no set."""
    return _read(_SET_FILES[task_key])
