"""Which template section a heading the template does not have belongs to (TASK-1092 lane DT).

Owner directive 2026-10-22: the case note follows its Document template exactly, and text the model
wrote under a non-template heading is MOVED into the matching template section, never dropped.

The same rule as the gateway's final conformance pass
(``packages/applications/src/services/consultation/summary/note-template-conformance.ts``
``matchSection``), so the harness merge and the stored note agree on where a block belongs:

1. **exact** — the heading IS a template heading under another spelling (case, spacing and
   punctuation carry no identity: ``Plan of Care - Current`` is ``Plan of Care – Current``);
2. **name** — the template heading sharing the most identifying words (``Presenting Complaints`` →
   ``Presenting Complaints & Updates``; on a tie, the heading with the fewest words of its own);
3. **synonym** — by meaning, through generic clinical-note vocabulary (``Assessment`` → a
   diagnosis / findings section, ``Subjective`` → the complaints section). Never one department's.

``None`` when nothing matches: the caller keeps the text with the section before it, labelled.
Pure.
"""

from __future__ import annotations

import re
from collections.abc import Sequence
from typing import Literal

MatchHow = Literal["exact", "name", "synonym"]

_STOP_WORDS = frozenset(
    {
        "a", "an", "and", "the", "of", "to", "for", "with", "in", "on", "by", "since", "last",
        "current", "update", "updates", "compared", "response", "strategy", "details", "detail",
        "note", "notes", "new", "previous", "today", "todays", "visit",
    }
)  # fmt: skip
_WEAK_WORDS = frozenset({"history", "patient", "clinical", "care", "general", "review", "and"})

#: concept → the words (in preference order) a template section must carry to receive it.
_CONCEPTS: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("subjective", ("complaint", "illness", "history")),
    ("objective", ("examination", "exam", "vital", "physical")),
    ("exam", ("examination", "exam", "physical")),
    ("vitals", ("vital", "examination", "exam")),
    ("assessment", ("diagnosis", "assessment", "impression", "finding")),
    ("impression", ("diagnosis", "assessment", "impression", "finding")),
    ("diagnosis", ("diagnosis", "assessment", "impression", "finding")),
    ("illness", ("illness", "complaint")),
    ("hpi", ("illness", "complaint")),
    ("complaint", ("complaint", "illness")),
    ("medication", ("medication", "treatment", "drug")),
    ("medicine", ("medication", "treatment", "drug")),
    ("drug", ("medication", "treatment", "drug")),
    ("prescription", ("medication", "treatment", "plan")),
    ("allergy", ("allergies", "allergy", "medication", "treatment")),
    ("allergies", ("allergies", "allergy", "medication", "treatment")),
    ("lab", ("investigation", "result", "lab")),
    ("labs", ("investigation", "result", "lab")),
    ("results", ("investigation", "result", "lab")),
    ("tests", ("investigation", "result", "lab")),
    ("investigation", ("investigation", "result", "lab")),
    ("plan", ("plan", "management")),
    ("management", ("plan", "management")),
    ("followup", ("follow", "monitoring")),
    ("follow", ("follow", "monitoring")),
    ("counselling", ("education", "counsel", "advice")),
    ("counseling", ("education", "counsel", "advice")),
    ("advice", ("education", "counsel", "advice")),
    ("demographics", ("demographic", "identifier", "identifiers")),
    ("identifiers", ("identifier", "demographic")),
)

_WORD_SPLIT = re.compile(r"[^\w]+|_", re.UNICODE)


def squash(value: str) -> str:
    """The comparison form of a title: letters and digits only, lower case."""
    return "".join(ch for ch in value.lower() if ch.isalnum())


def _words(title: str) -> list[str]:
    return [w for w in _WORD_SPLIT.split(title.lower()) if w and w not in _STOP_WORDS]


def _strong(title: str) -> list[str]:
    return [w for w in _words(title) if w not in _WEAK_WORDS]


def _same_word(a: str, b: str) -> bool:
    if a == b:
        return True
    return min(len(a), len(b)) >= 4 and (a.startswith(b) or b.startswith(a))


def match_section(title: str, headings: Sequence[tuple[str, str]]) -> tuple[str, MatchHow] | None:
    """``(key, how)`` of the template section ``title`` belongs to, or ``None``.

    ``headings`` is the template's ``(key, title)`` list, in order.
    """
    target = squash(title)
    if not target:
        return None
    for key, heading in headings:
        if squash(heading) == target or squash(key) == target:
            return key, "exact"

    own = _strong(title)
    best: tuple[str, int, int] | None = None
    for key, heading in headings:
        theirs = _strong(heading)
        score = sum(1 for w in own if any(_same_word(w, o) for o in theirs))
        if score > 0 and (
            best is None or score > best[1] or (score == best[1] and len(theirs) < best[2])
        ):
            best = (key, score, len(theirs))
    if best is not None:
        return best[0], "name"

    for word in _words(title):
        concept = next((wanted for name, wanted in _CONCEPTS if _same_word(word, name)), None)
        if concept is None:
            continue
        for wanted in concept:
            for key, heading in headings:
                if any(_same_word(wanted, other) for other in _words(heading)):
                    return key, "synonym"
    return None
