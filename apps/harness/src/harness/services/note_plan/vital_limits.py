"""TASK-1154 — a vital no person can have, flagged for the clinician to verify.

The coverage check compares a reading with its sources, so "HR 808 bpm" passes when the transcript
misheard 88 as 808. This reads the note alone, against ``plan.coverage.vital_limits``. It only raises:
the real value is unknown, so the note keeps its text and nothing repairs it.

These patterns are stricter than coverage's readers on purpose. There a stray number costs a
comparison; here it would tell a clinician that "Pulse rate regular, 12 lead ECG" is a pulse of 12.
A reading is a vital's name, then only linking words, then the number.
"""

from __future__ import annotations

import re
from collections.abc import Collection, Mapping

from harness.services.note_plan.coverage import _BP_NAME, _normalise, _without_citations
from harness.services.note_plan.models import CoverageGap, NotePlanV1, VitalLimits, VitalRange

_KIND = "implausible_vital"
_LINK = r"(?:\s|[:=~-]|\b(?:is|was|of|at|rate|reading|now|today)\b)*"
_VALUE = r"(?P<value>\d{1,4}(?:\.\d+)?)"
#: A number followed by one of these counts something else: a dose, a duration, an ECG lead.
_NOT_A_READING = (
    r"(?!\d|/|\.\d|\s*(?:mg|mcg|ug|g|gm|ml|l|ms|sec\w*|min\w*|hours?|hrs?|days?|weeks?|months?|years?"
    r"|yrs?|lead\w*|litres?|liters?|times|tab\w*)\b)"
)
_BP = re.compile(
    _BP_NAME + _LINK + r"(?P<high>\d{2,4})\s*(?:/|\bby\b|\bover\b)\s*(?P<low>\d{2,4})(?!\d|/|\.\d)"
)
_SINGLE: tuple[tuple[str, str, re.Pattern[str]], ...] = (
    (
        "pulse",
        "pulse",
        re.compile(
            r"(?<![a-z])(?:pulse(?: rate)?|heart rate|hr|p\.r\.?|pr(?!\s*interval))(?![a-z])"
            + _LINK
            + _VALUE
            + _NOT_A_READING
        ),
    ),
    (
        "respiratory rate",
        "respiratory_rate",
        re.compile(
            r"(?<![a-z])(?:rr|resp(?:iratory|iration)? rate|breathing rate)(?![a-z])"
            + _LINK
            + _VALUE
            + _NOT_A_READING
        ),
    ),
    (
        "SpO2",
        "spo2",
        re.compile(
            r"(?<![a-z])(?:spo2|sp02|o2 sat(?:uration)?s?|oxygen saturation|saturation|sats?)(?![a-z])"
            + _LINK
            + _VALUE
            + _NOT_A_READING
        ),
    ),
)
_TEMPERATURE = re.compile(
    r"(?<![a-z])(?:temp|temperature)(?![a-z])"
    + _LINK
    + _VALUE
    + _NOT_A_READING
    + r"\s*(?:°|deg\w*)?\s*(?P<unit>[cf])?(?![a-z])"
)


def is_implausible_vital_gap(gap: CoverageGap) -> bool:
    return gap.kind == _KIND


def _inside(value: float, limits: VitalRange) -> bool:
    return limits.min <= value <= limits.max


def _temperature_inside(value: float, unit: str | None, limits: VitalLimits) -> bool:
    if unit == "c":
        return _inside(value, limits.temperature_c)
    if unit == "f":
        return _inside(value, limits.temperature_f)
    return _inside(value, limits.temperature_c) or _inside(value, limits.temperature_f)


def _impossible(text: str, limits: VitalLimits) -> list[tuple[str, str]]:
    """Every (vital, value as written) the normalised text states outside its limits."""
    found: list[tuple[str, str]] = []
    for match in _BP.finditer(text):
        high, low = match.group("high"), match.group("low")
        if not (_inside(float(high), limits.systolic) and _inside(float(low), limits.diastolic)):
            found.append(("blood pressure", f"{high}/{low}"))
    for name, field, pattern in _SINGLE:
        for match in pattern.finditer(text):
            if not _inside(float(match.group("value")), getattr(limits, field)):
                found.append((name, match.group("value")))
    for match in _TEMPERATURE.finditer(text):
        if not _temperature_inside(float(match.group("value")), match.group("unit"), limits):
            found.append(("temperature", match.group("value")))
    return found


def vital_limit_gaps(
    plan: NotePlanV1, sections: Mapping[str, str], keys: Collection[str]
) -> list[CoverageGap]:
    """One gap per impossible reading in the sections this run wrote, repeats of it counted once."""
    limits = plan.coverage.vital_limits
    if limits is None:
        return []
    gaps: list[CoverageGap] = []
    seen: set[tuple[str, str, str]] = set()
    for key in keys:
        text = _normalise(_without_citations(sections.get(key, "")))
        for vital, value in _impossible(text, limits):
            if (key, vital, value) in seen:
                continue
            seen.add((key, vital, value))
            gaps.append(
                CoverageGap(
                    kind=_KIND,
                    section_key=key,
                    detail=f"The note states {vital} {value}, which is outside what a person can"
                    " have. Check it against the recording.",
                )
            )
    return gaps
