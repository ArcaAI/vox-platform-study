"""Structured identifiers found by declared rules, beside the model's PII spans.

The one safety model misses identifiers a rule finds exactly: on the TASK-1049 golden set it
left phone numbers, Aadhaar, PAN and URLs in text bound for a cloud model. So masking reads
two sources. Where they overlap the result covers both, so neither source unmasks a character
the other would mask: a rule's match inside a model's wider address leaves the street masked,
and a model span that clipped an identifier grows to the whole of it.

**The mechanism is code; the rules are not** (`.claude/rules/00-project-context.md`). The rules
ride `piiStructuredRules` on the `guardrail.pii` row, so they resolve tenant → SYSTEM with that
selection. Absent means no opinion: masking is the model's alone, as before the key existed.

**A declared rule set that cannot be compiled raises.** Dropping a bad rule would silently send
that identifier to a cloud model, so the caller fails closed instead (503 on the screen, 502 on
redact).

This module is standard library only: `apps/nlp/scripts/bench_pii.py` loads it from this file,
so the bench measures the code production runs.
"""

from __future__ import annotations

import re
from collections.abc import Sequence
from dataclasses import dataclass, replace
from typing import Any, Final

#: Bounds on a declared rule set. They are a limit on what this module will run, not tuning.
MAX_RULES: Final = 64
MAX_PATTERN_CHARS: Final = 512

#: A rule's span is exact, so it carries full confidence.
RULE_SCORE: Final = 1.0

_VERHOEFF_D: Final = (
    (0, 1, 2, 3, 4, 5, 6, 7, 8, 9),
    (1, 2, 3, 4, 0, 6, 7, 8, 9, 5),
    (2, 3, 4, 0, 1, 7, 8, 9, 5, 6),
    (3, 4, 0, 1, 2, 8, 9, 5, 6, 7),
    (4, 0, 1, 2, 3, 9, 5, 6, 7, 8),
    (5, 9, 8, 7, 6, 0, 4, 3, 2, 1),
    (6, 5, 9, 8, 7, 1, 0, 4, 3, 2),
    (7, 6, 5, 9, 8, 2, 1, 0, 4, 3),
    (8, 7, 6, 5, 9, 3, 2, 1, 0, 4),
    (9, 8, 7, 6, 5, 4, 3, 2, 1, 0),
)
_VERHOEFF_P: Final = (
    (0, 1, 2, 3, 4, 5, 6, 7, 8, 9),
    (1, 5, 7, 6, 2, 8, 3, 0, 9, 4),
    (5, 8, 0, 3, 7, 9, 6, 1, 4, 2),
    (8, 9, 1, 6, 0, 4, 3, 5, 2, 7),
    (9, 4, 5, 3, 1, 2, 6, 8, 7, 0),
    (4, 2, 8, 6, 5, 7, 3, 9, 0, 1),
    (2, 7, 9, 3, 8, 0, 6, 4, 1, 5),
    (7, 0, 4, 6, 9, 1, 3, 2, 5, 8),
)


def _verhoeff_valid(value: str) -> bool:
    """The Aadhaar checksum, over the digits of ``value``."""
    checksum = 0
    digits = [int(char) for char in value if char.isdigit()]
    for position, digit in enumerate(reversed(digits)):
        checksum = _VERHOEFF_D[checksum][_VERHOEFF_P[position % 8][digit]]
    return bool(digits) and checksum == 0


#: The checks a rule may name. A check is an algorithm, so it is code; a rule selects one.
_CHECKS: Final = {"verhoeff": _verhoeff_valid}


class PiiStructuredRulesError(ValueError):
    """A declared `piiStructuredRules` value cannot be run. Says which rule, never any text."""


@dataclass(frozen=True)
class StructuredRule:
    """One compiled rule. ``group`` 0 is the whole match, otherwise the anchored value."""

    rule_id: str
    label: str
    pattern: re.Pattern[str]
    group: int = 0
    check: str | None = None


@dataclass(frozen=True)
class StructuredMatch:
    """One rule's hit, in the coordinates of the text it was found in."""

    label: str
    start: int
    end: int


def _compile_rule(index: int, raw: Any) -> StructuredRule:
    if not isinstance(raw, dict):
        raise PiiStructuredRulesError(f"rule {index} is not an object")
    rule_id, label, source = raw.get("id"), raw.get("label"), raw.get("pattern")
    if not (isinstance(rule_id, str) and rule_id.strip()):
        raise PiiStructuredRulesError(f"rule {index} has no id")
    if not (isinstance(label, str) and label.strip()):
        raise PiiStructuredRulesError(f"rule {rule_id!r} has no label")
    if not (isinstance(source, str) and 0 < len(source) <= MAX_PATTERN_CHARS):
        raise PiiStructuredRulesError(
            f"rule {rule_id!r} needs a pattern of 1 to {MAX_PATTERN_CHARS} characters"
        )
    try:
        pattern = re.compile(source)
    except re.error as exc:
        raise PiiStructuredRulesError(f"rule {rule_id!r} does not compile: {exc}") from exc
    group = raw.get("group", 0)
    if isinstance(group, bool) or not isinstance(group, int) or not 0 <= group <= pattern.groups:
        raise PiiStructuredRulesError(f"rule {rule_id!r} names a group its pattern lacks")
    check = raw.get("check")
    if check is not None and check not in _CHECKS:
        raise PiiStructuredRulesError(f"rule {rule_id!r} names an unknown check")
    return StructuredRule(rule_id, label, pattern, group, check)


def compile_rules(value: Any) -> tuple[StructuredRule, ...]:
    """Compile a `piiStructuredRules` value. ``None`` ⇒ no opinion ⇒ no rules.

    Raises :class:`PiiStructuredRulesError` on anything else that is not a valid rule set.
    """
    if value is None:
        return ()
    rules = value.get("rules") if isinstance(value, dict) else None
    if not isinstance(rules, list):
        raise PiiStructuredRulesError("piiStructuredRules needs a `rules` list")
    if len(rules) > MAX_RULES:
        raise PiiStructuredRulesError(f"piiStructuredRules declares over {MAX_RULES} rules")
    return tuple(_compile_rule(index, raw) for index, raw in enumerate(rules))


def find_matches(rules: Sequence[StructuredRule], text: str) -> list[StructuredMatch]:
    """Every rule's hits in ``text``. Where hits intersect, the longest wins (ties: rule order)."""
    found: list[StructuredMatch] = []
    for rule in rules:
        check = _CHECKS[rule.check] if rule.check is not None else None
        for match in rule.pattern.finditer(text):
            start, end = match.span(rule.group)
            if end > start and (check is None or check(match.group(rule.group))):
                found.append(StructuredMatch(rule.label, start, end))
    kept: list[StructuredMatch] = []
    for hit in sorted(found, key=lambda m: (m.start - m.end, m.start)):
        if not any(k.start < hit.end and hit.start < k.end for k in kept):
            kept.append(hit)
    return sorted(kept, key=lambda m: m.start)


def merge_overlapping(spans: Sequence[Any], found: Sequence[Any]) -> list[Any]:
    """``spans`` and the rules' ``found`` spans, each overlapping group as one span over its whole.

    The group takes the longest member's label and score; on a tie, the rule's. Both inputs are
    one frozen dataclass with ``start`` and ``end``, in one text's coordinates.
    """
    tagged = sorted(
        [(span, False) for span in spans] + [(span, True) for span in found],
        key=lambda item: item[0].start,
    )
    merged: list[Any] = []
    group: list[tuple[Any, bool]] = []
    for item in [*tagged, None]:
        if group and (item is None or item[0].start >= max(s.end for s, _ in group)):
            lead = max(group, key=lambda member: (member[0].end - member[0].start, member[1]))[0]
            merged.append(
                replace(lead, start=group[0][0].start, end=max(s.end for s, _ in group))
            )
            group = []
        if item is not None:
            group.append(item)
    return merged
