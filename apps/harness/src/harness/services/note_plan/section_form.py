"""BUG-098 — a section the Document template sets to BULLETS is stored as bullet lines.

Pure and deterministic. It runs on the note as it is stored, after every check, because the model
may answer in running text and the post-pass writes further sentences in. It only moves text onto
lines: it never rewords, and a clause never leaves the citation that supports it.
"""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence

from harness.services.note_plan.merge import NOT_DISCUSSED_MARKER
from harness.services.note_plan.models import NotePlanV1
from harness.services.note_plan.postpass import _LIST_MARKER, _sentences

#: The form of a section this module formats (``NotePlanHeading.form``).
FORM_BULLETS = "BULLETS"

_MARKER = "- "
_CITATION = re.compile(r"\[[^\]]*\]")
#: A citation the sentence splitter left at the start of the next sentence ("A. [S1] B.").
_LEADING_CITATION = re.compile(r"^(?P<cite>\[[^\]]*\])\s*(?P<rest>.*)$")
#: OD-1 — the label that says a sentence is an earlier record, not this visit's.
_EARLIER_RECORD = re.compile(r"^(?P<label>Earlier record(?: \([^)]*\))?:)\s+(?P<rest>.+)$")
#: Any other lead ("Vitals: BP 120/80; HR 80") may govern every clause after it.
_OTHER_LEAD = re.compile(r"^[^;:\[\]()]{1,40}:\s")


def _clauses(sentence: str) -> list[str]:
    """``sentence`` split on semicolons outside brackets and parentheses."""
    clauses: list[str] = []
    depth = 0
    start = 0
    for at, char in enumerate(sentence):
        if char in "([":
            depth += 1
        elif char in ")]":
            depth = max(0, depth - 1)
        elif char == ";" and depth == 0:
            clauses.append(sentence[start:at])
            start = at + 1
    clauses.append(sentence[start:])
    return [clause.strip() for clause in clauses if clause.strip()]


def _items(sentence: str) -> list[str]:
    """One sentence as list items. OD-2 — uncited clauses before a citation stay with it, because
    that citation may support them too; only what follows the last citation stands alone."""
    labelled = _EARLIER_RECORD.match(sentence)
    label = labelled.group("label") if labelled else None
    text = labelled.group("rest") if labelled else sentence
    if label is None and _OTHER_LEAD.match(sentence):
        return [sentence]
    items: list[str] = []
    run: list[str] = []
    for clause in _clauses(text):
        run.append(clause)
        if _CITATION.search(clause):
            items.append("; ".join(run))
            run = []
    items.extend(run)
    return [f"{label} {item}" for item in items] if label else items


def _line_items(line: str) -> list[str]:
    sentences: list[str] = []
    for sentence in _sentences(line):
        lead = _LEADING_CITATION.match(sentence.text)
        if lead and sentences:
            sentences[-1] = f"{sentences[-1]} {lead.group('cite')}"
            if lead.group("rest"):
                sentences.append(lead.group("rest"))
        else:
            sentences.append(sentence.text)
    return [item for sentence in sentences for item in _items(sentence)]


def bullet_lines(body: str) -> str:
    """``body`` with every item on its own ``- `` line.

    A line that already has a list marker keeps it (and its order), and a line that only names a
    group ("Allergies:") stays a sub-heading.
    """
    if body.strip() == NOT_DISCUSSED_MARKER:
        return body
    lines: list[str] = []
    for line in body.split("\n"):
        stripped = line.strip()
        if not stripped or _LIST_MARKER.match(line) or stripped.endswith(":"):
            lines.append(line)
        else:
            lines.extend(f"{_MARKER}{item}" for item in _line_items(stripped))
    return "\n".join(lines)


def format_bullet_sections(
    plan: NotePlanV1, generated: Mapping[str, str], written: Sequence[str]
) -> dict[str, str]:
    """The sections this run wrote whose heading is BULLETS and whose text changes."""
    formatted: dict[str, str] = {}
    for heading in plan.headings:
        if heading.form != FORM_BULLETS or heading.key not in written:
            continue
        body = generated.get(heading.key)
        if body and (lines := bullet_lines(body)) != body:
            formatted[heading.key] = lines
    return formatted
