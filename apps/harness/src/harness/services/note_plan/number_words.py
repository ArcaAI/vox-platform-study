"""Number words as digits ("five hundred" -> "500"), shared by the regression guard and coverage.

A dose is the same dose however it was written: "five hundred", "five-hundred", "twelve hundred".
A lone "one" is left alone ("one of the"). Kept in its own module so ``coverage`` and
``regen_guard`` (which imports ``coverage``) share one implementation.
"""

from __future__ import annotations

import re
from collections.abc import Sequence

_ONES = {
    w: i
    for i, w in enumerate(
        "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen "
        "fifteen sixteen seventeen eighteen nineteen".split()
    )
}
_TENS = {
    w: 10 * i
    for i, w in enumerate("_ _ twenty thirty forty fifty sixty seventy eighty ninety".split())
    if w != "_"
}
_MULTIPLIERS = {"hundred": 100, "thousand": 1000}
NUMBER_WORDS = frozenset(_ONES) | frozenset(_TENS) | frozenset(_MULTIPLIERS)
_NUMBER_RUN = re.compile(
    r"\b(?:" + "|".join(sorted(NUMBER_WORDS, key=len, reverse=True)) + r")"
    r"(?:[\s-]+(?:and\s+)?(?:" + "|".join(sorted(NUMBER_WORDS, key=len, reverse=True)) + r"))*\b",
    re.IGNORECASE,
)


def _run_value(words: Sequence[str]) -> int | None:
    """The value of a run of number words ("five hundred" → 500), or None when it is not one."""
    total = current = 0
    previous = ""
    for word in words:
        # "two three" is two numbers, not five; a ones word only follows a tens word or "hundred".
        if word in _ONES:
            if previous and previous not in _TENS and previous not in _MULTIPLIERS:
                return None
            if previous in _TENS and _ONES[word] >= 10:
                return None
            current += _ONES[word]
        elif word in _TENS:
            if previous and previous not in _MULTIPLIERS:
                return None
            current += _TENS[word]
        elif word in _MULTIPLIERS:
            if current == 0 and total == 0:
                return None  # a bare "hundred" is not a quantity
            if word == "hundred":
                current *= 100
            else:
                total, current = total + current * 1000, 0
        else:
            return None
        previous = word
    return total + current


def digits(text: str) -> str:
    """Number words as digits ("five hundred" → "500"), so a dose is the same dose however it was
    written. A lone "one" is left alone ("one of the")."""

    def _swap(match: re.Match[str]) -> str:
        words = [w for w in re.split(r"[\s-]+", match.group(0).lower()) if w != "and"]
        value = _run_value(words)
        if value is None or words == ["one"]:
            return match.group(0)
        return str(value)

    return _NUMBER_RUN.sub(_swap, text)
