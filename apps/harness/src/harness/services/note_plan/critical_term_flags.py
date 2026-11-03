"""Flag a note line whose side contradicts the segments it cites. Never edits the note.

A wrong side reads as a perfectly good sentence, so this compares a line with its own citations:
"left knee" cited to segments that say only "right knee" is flagged for the clinician. Each flag
names the span and why. The pass returns flags and nothing else, because a note value is the
clinician's to change, and a line with no citation or no side in its sources cannot be judged.

The vocabulary is configuration, so no config means no flags.
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from typing import Any

import structlog

from harness.services.note_plan.coverage import _MAX_RANGE_LABELS, citation_labels, spoken_rows
from harness.services.note_plan.models import CoverageResultV1, NotePlanV1

logger = structlog.get_logger(__name__)

_CITATION = re.compile(r"\[(?P<body>[^\]]*\b[SAR]\d+[^\]]*)\]")
_RANGE = re.compile(r"\bS(?P<first>\d{1,9})\s*-\s*S?(?P<last>\d{1,9})\b")
#: A citation may follow its sentence's full stop, so a sentence ends only where more text follows.
_SENTENCE_END = re.compile(r"[.!?]\s+(?=\S)")


def _alternation(terms: list[str]) -> str:
    return "|".join(re.escape(term) for term in sorted(set(terms), key=len, reverse=True))


def _side_part_pattern(config: Mapping[str, Any]) -> re.Pattern[str]:
    left = _alternation(config["leftTerms"])
    right = _alternation(config["rightTerms"])
    parts = _alternation(config["bodyPartTerms"])
    gap = int(config["maxGapTokens"])
    return re.compile(
        rf"\b(?:(?P<left>{left})|(?P<right>{right}))\b(?:\s+[\w-]+){{0,{gap}}}?\s+(?P<part>{parts})\b",
        re.IGNORECASE,
    )


def _sides_by_part(text: str, pattern: re.Pattern[str]) -> dict[str, set[str]]:
    sides: dict[str, set[str]] = {}
    for match in pattern.finditer(text):
        side = "left" if match.group("left") else "right"
        sides.setdefault(match.group("part").lower(), set()).add(side)
    return sides


def _labels(body: str) -> list[str]:
    def expand(match: re.Match[str]) -> str:
        first, last = int(match["first"]), int(match["last"])
        if last - first + 1 > _MAX_RANGE_LABELS:
            return ""  # model output, so never sized by it: a wider range cites no lines
        return ", ".join(f"S{n}" for n in range(first, last + 1))

    ranged = _RANGE.sub(expand, body)
    labels: list[str] = []
    for part in re.split(r"[;,]", ranged):
        if part.strip():
            labels.extend(citation_labels(part))
    return list(dict.fromkeys(labels))


def laterality_flags(
    note: str,
    segments: Mapping[str, str],
    config: Mapping[str, Any] | None,
) -> list[dict[str, Any]]:
    """The conflicts between *note* and the *segments* (label → text) its lines cite."""
    if not config:
        return []
    pattern = _side_part_pattern(config)
    flags: list[dict[str, Any]] = []
    previous_end = 0
    for citation in _CITATION.finditer(note):
        chunk_start = previous_end
        previous_end = citation.end()
        sentence_starts = [
            m.end() for m in _SENTENCE_END.finditer(note, chunk_start, citation.start())
        ]
        start = sentence_starts[-1] if sentence_starts else chunk_start
        labels = [label for label in _labels(citation["body"]) if label in segments]
        if not labels:
            continue
        cited = _sides_by_part(" . ".join(segments[label] for label in labels), pattern)
        for match in pattern.finditer(note, start, citation.start()):
            side = "left" if match.group("left") else "right"
            part = match.group("part").lower()
            other = "right" if side == "left" else "left"
            if cited.get(part) == {other}:
                flags.append(
                    {
                        "kind": "laterality_conflict",
                        "reason": f"cited_segments_say_{other}",
                        "start": match.start(),
                        "end": match.end(),
                        "text": match.group(0),
                        "bodyPart": part,
                        "labels": labels,
                    }
                )
    return flags


def with_laterality_flags(
    coverage: CoverageResultV1, note: str, plan: NotePlanV1
) -> CoverageResultV1:
    """*coverage* with the stored *note*'s conflicts added. Its status and gaps stay as they are.

    A flag is advisory, so it must not send a note to review, and a malformed row costs its flags
    rather than the note.
    """
    try:
        flags = laterality_flags(note, spoken_rows(plan), plan.laterality_vocabulary)
    except (KeyError, TypeError, ValueError, re.error) as exc:
        logger.warning(
            "harness.note_plan.laterality_vocabulary_unusable", error_type=type(exc).__name__
        )
        return coverage
    return coverage.model_copy(update={"laterality_flags": flags}) if flags else coverage
