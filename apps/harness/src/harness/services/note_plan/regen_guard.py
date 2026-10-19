"""TASK-1079 N2-C — a regenerated note never silently loses what the previous version stated.

e2e r8: a regenerate samples at the platform floor (``regen_sampling.py``) so the note can differ,
and on the small local model the CONTENT varied, not just the wording: a v2 wrote "Not discussed"
for Treatment History and Diagnosis, another dropped the plan line "come back with the ECG/troponin
results", another dropped the ECG result from Investigations.

A SUPERSEDING run compares each section it wrote with the previous version's text
(``previousSections`` on the plan envelope — apps/api cuts it from the latest note version, the
harness has no other read of it). Pure; no model call. A section is a regression when

* it is now unwritten ("Not discussed", empty) while the previous version stated something there
  that the sources state; or
* it no longer states a term the previous version stated there FROM THE SOURCES — an acronym or
  code (ECG, HbA1c), a value with a unit, or a content word — and either that term is gone from the
  whole note or the section lost two or more such terms (one term moving to another section is a
  move, a run of them is a dropped sentence).

"From the sources" is the guard's whole safety: a term no input block states (the previous AI draft
excepted — it is the thing being checked) was never grounded, so a regenerate that drops it is a
correction, not a loss. A greeting or an invented drug can therefore never be "restored".

Each regression is an ``ungrounded`` coverage gap on its section: the executor's ONE repair call is
asked to put it back (the gap's detail is its Fix line), and what the repair still leaves out stays
a gap, so the note goes to review instead of losing content silently.
"""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence

from harness.services.note_plan.coverage import extract_numbers
from harness.services.note_plan.merge import NOT_DISCUSSED_MARKER
from harness.services.note_plan.models import CoverageGap, CoverageResultV1, NotePlanV1

#: Every regression gap's detail carries this phrase; it is how one is told from the other gaps,
#: and the repair-instruction strip (``coverage.strip_repair_directives``) removes a copy of it.
REGRESSION_PHRASE = "the previous version of this note"

#: Blocks that are the previous note itself — never evidence that a term is grounded.
_DRAFT_ROLES = frozenset({"draft_ai", "draft_clinician"})
_BRACKET = re.compile(r"\[[^\]]*\]")
_TOKEN = re.compile(r"[A-Za-z][A-Za-z0-9'-]*")
#: "Not discussed", "None.", "N/A", "Not mentioned in this consultation." — a section with nothing.
_UNWRITTEN = re.compile(
    r"^(?:not\s+(?:discussed|mentioned|documented|recorded|stated|reported|specified)|none|nil|n/?a)"
    r"\b[^.]{0,60}\.?$",
    re.IGNORECASE,
)
#: A content word: letters only, at least this long.
_MIN_WORD = 6
#: How many lost terms a gap names at most.
_MAX_NAMED = 6
#: Long words too generic to stand for a clinical statement. A lexicon of the check, not a setting.
_FILLER = frozenset(
    {
        "patient", "patients", "advised", "advice", "reports", "reported", "review", "reviewed",
        "follow", "history", "discussed", "mentioned", "today", "previous", "current",
        "currently", "during", "without", "should", "continue", "continued", "consultation",
        "encounter", "transcript", "record", "records", "clinic", "doctor", "stated", "states",
        "stating", "noted", "normal", "within", "before", "further", "another", "because",
        "having", "including", "regarding", "already", "earlier", "visit", "section", "written",
        "please", "thanks", "morning", "evening", "afternoon", "results", "result", "planned",
        "advise", "explained", "informed", "requested", "patient's", "daily", "twice",
    }
)  # fmt: skip


def _stem(word: str) -> str:
    word = word.lower().removesuffix("'s")
    if len(word) > 4 and word.endswith("s") and not word.endswith("ss"):
        word = word[:-1]
    return word


def _is_code(token: str) -> bool:
    """ECG, BP, HbA1c, T2DM — two capitals, or letters mixed with digits."""
    capitals = sum(char.isupper() for char in token)
    digits = any(char.isdigit() for char in token)
    return capitals >= 2 or (digits and any(char.isalpha() for char in token))


def _plain(text: str) -> str:
    """The text without citations / placeholders (``[S4 E2]``, ``[PATIENT_NAME]``)."""
    return _BRACKET.sub(" ", text)


def _words(text: str) -> set[str]:
    return {_stem(token) for token in _TOKEN.findall(_plain(text))}


def _terms(text: str) -> dict[str, str]:
    """``stem → as written`` for every salient term of ``text``, in order."""
    found: dict[str, str] = {}
    for token in _TOKEN.findall(_plain(text)):
        stem = _stem(token)
        if _is_code(token) or (token.isalpha() and len(token) >= _MIN_WORD and stem not in _FILLER):
            found.setdefault(stem, token)
    return found


def _unwritten(text: str | None) -> bool:
    body = " ".join(_plain(text or "").split()).strip()
    return not body or body == NOT_DISCUSSED_MARKER or bool(_UNWRITTEN.match(body))


def _sources(plan: NotePlanV1) -> str:
    return "\n".join(block.content for block in plan.blocks if block.role not in _DRAFT_ROLES)


def _gap(plan: NotePlanV1, key: str, named: Sequence[str], emptied: bool) -> CoverageGap:
    title = plan.heading_title(key)
    terms = ", ".join(named[:_MAX_NAMED])
    if emptied:
        detail = (
            f"{title} was written as not discussed, but {REGRESSION_PHRASE} stated it from the "
            f"sources ({terms}). Restore it from the consultation before signing."
        )
    else:
        detail = (
            f"{title} no longer states what {REGRESSION_PHRASE} stated from the sources: {terms}. "
            "Restore it from the consultation before signing."
        )
    return CoverageGap(kind="ungrounded", section_key=key, detail=detail)


def regression_gaps(
    plan: NotePlanV1,
    previous: Mapping[str, str],
    current: Mapping[str, str],
    keys: Sequence[str],
) -> list[CoverageGap]:
    """One gap per section of ``keys`` (template order) that lost grounded content the previous
    version stated. ``current`` is the WHOLE note (preserved sections included)."""
    if not previous:
        return []
    source_text = _sources(plan)
    source_words = _words(source_text)
    source_numbers = set(extract_numbers(source_text))
    note_words = set().union(*(_words(text) for text in current.values())) if current else set()
    note_numbers = {n for text in current.values() for n in extract_numbers(text)}
    wanted = set(keys)
    gaps: list[CoverageGap] = []
    for heading in plan.headings:
        key = heading.key
        before = previous.get(key)
        if key not in wanted or _unwritten(before):
            continue
        assert before is not None  # noqa: S101 — _unwritten(None) is True
        grounded = {stem: shown for stem, shown in _terms(before).items() if stem in source_words}
        numbers = [n for n in extract_numbers(before) if n in source_numbers]
        after = current.get(key, "")
        if _unwritten(after):
            named = [*grounded.values(), *(f"{value} {unit}" for value, unit in numbers)]
            if named:
                gaps.append(_gap(plan, key, named, emptied=True))
            continue
        after_words = _words(after)
        after_numbers = set(extract_numbers(after))
        lost = {stem: shown for stem, shown in grounded.items() if stem not in after_words}
        lost_numbers = [n for n in numbers if n not in after_numbers]
        gone = [stem for stem in lost if stem not in note_words]
        gone_numbers = [n for n in lost_numbers if n not in note_numbers]
        if gone or gone_numbers or len(lost) + len(lost_numbers) >= 2:
            named = [*lost.values(), *(f"{value} {unit}" for value, unit in lost_numbers)]
            gaps.append(_gap(plan, key, named, emptied=False))
    return gaps


def is_regression_gap(gap: CoverageGap) -> bool:
    return gap.kind == "ungrounded" and REGRESSION_PHRASE in gap.detail


def settle_regressions(coverage: CoverageResultV1, gaps: Sequence[CoverageGap]) -> CoverageResultV1:
    """``coverage`` with its regression gaps replaced by ``gaps`` (the note as it is stored)."""
    kept = [gap for gap in coverage.gaps if not is_regression_gap(gap)]
    merged = [*kept, *gaps]
    if merged == list(coverage.gaps):
        return coverage
    status = coverage.status
    if status != "unchecked":
        status = "gaps" if merged else "complete"
    return coverage.model_copy(update={"status": status, "gaps": merged})
