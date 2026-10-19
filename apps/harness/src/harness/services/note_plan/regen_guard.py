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
* the previous version stated a term there FROM THE SOURCES — an acronym or code (ECG, HbA1c), a
  value with a unit, or a content word — that is gone from the WHOLE note. A term the post-pass moved
  to another section (rehome, earlier-out-of-exam, plan / follow-up and illness / complaint dedupe)
  is still stated: asking the repair to put it back would recreate the duplicate the post-pass took
  out (TASK-1079 review H1).

"From the sources" is the guard's whole safety: a term no input block states (the previous AI draft
excepted — it is the thing being checked) was never grounded, so a regenerate that drops it is a
correction, not a loss. A greeting or an invented drug can therefore never be "restored". Since the
TASK-1079 review (H2) grounding has two tiers:

* a term or value the CURRENT encounter states (its transcript and ledger lines, this consultation's
  results and uploads) is asked to be restored;
* one only the history states (the pre-summary / clinic record, an earlier encounter) is a gap the
  repair is asked to CHECK, because the history may no longer hold;
* a history value a current line supersedes — the same drug or test at another value in the same unit
  (metformin 500 mg → 1000 mg, a stale clinic HbA1c) — is no gap at all;
* a term the sources state only after a negation ("No hypertension") is not grounded.

The known clinic misspellings the post-pass corrects (``postpass._corrected_misspellings``) are
corrected on every side before comparing (review M2), so "Ocassional" stored before that map existed
is not "lost" when the regenerate writes "Occasional".

Each regression is an ``ungrounded`` coverage gap on its section: the executor's ONE repair call is
asked to put it back (the gap's detail is its Fix line), and what the repair still leaves out stays
a gap, so the note goes to review instead of losing content silently.

The guard has a kill switch, ``notePlan.regenerate.regressionGuard`` (default ON), read like the
other ``notePlan.regenerate.*`` keys (``regen_sampling.py``).
"""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Literal

from harness.services.note_plan import regen_sampling
from harness.services.note_plan.coverage import NumberKey, extract_numbers
from harness.services.note_plan.merge import NOT_DISCUSSED_MARKER
from harness.services.note_plan.models import (
    CoverageGap,
    CoverageResultV1,
    NotePlanBlock,
    NotePlanV1,
)
from harness.services.note_plan.postpass import _corrected_misspellings

#: Every regression gap's detail carries this phrase; it is how one is told from the other gaps,
#: and the repair-instruction strip (``coverage.strip_repair_directives``) removes a copy of it.
REGRESSION_PHRASE = "the previous version of this note"
#: The kill switch — mirrors the gateway descriptor key (``consumedBy: ['harness']``); default ON.
REGRESSION_GUARD_KEY = "notePlan.regenerate.regressionGuard"

#: Blocks that are the previous note itself — never evidence that a term is grounded.
_DRAFT_ROLES = frozenset({"draft_ai", "draft_clinician"})
#: Blocks of THIS consultation that belong to no one encounter: its results and uploads.
_CURRENT_ROLES = frozenset({"results", "attachment_transcript"})
_ENCOUNTER_ROLES = frozenset({"encounter_transcript", "encounter_ledger"})
#: A transcript line's lead label names its encounter (``[S4 E2 Doctor 00:02]``).
_LINE_ENCOUNTER = re.compile(r"^\s*\[[SA]\d+\s+E(?P<seq>\d+)\b")
#: A ledger line names its encounter in its fact id (``E2-F3 dose_change: …``).
_FACT_ENCOUNTER = re.compile(r"\bE(?P<seq>\d+)-F\d+\b")
#: A block names its encounter in its label ("Encounter 2 transcript") or key ("ledger_1").
_BLOCK_ENCOUNTER = re.compile(r"\bencounter[ _](?P<seq>\d+)\b|_(?P<tail>\d+)$", re.IGNORECASE)
#: A clause ends at a sentence or list stop; a negation reaches to the end of its clause.
_CLAUSE_STOP = re.compile(r"[.;:,!?](?:\s+|$)|\s+but\s+", re.IGNORECASE)
_NEGATION = re.compile(
    r"\b(?:no|not|nil|never|none|without|absent|denie[sd]|deny|negative\s+for|free\s+of)\b",
    re.IGNORECASE,
)
#: A value is read with the terms of its own sub-clause ("metformin 500 mg and amlodipine 5 mg").
_SUBCLAUSE_STOP = re.compile(r"\s+(?:and|with|then|plus)\s+", re.IGNORECASE)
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

Tier = Literal["current", "history"]


_UNITS = {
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
_NUMBER_WORDS = frozenset(_UNITS) | frozenset(_TENS) | frozenset(_MULTIPLIERS)
_NUMBER_RUN = re.compile(
    r"\b(?:" + "|".join(sorted(_NUMBER_WORDS, key=len, reverse=True)) + r")"
    r"(?:[\s-]+(?:and\s+)?(?:" + "|".join(sorted(_NUMBER_WORDS, key=len, reverse=True)) + r"))*\b",
    re.IGNORECASE,
)


def _run_value(words: Sequence[str]) -> int | None:
    """The value of a run of number words ("five hundred" → 500), or None when it is not one."""
    total = current = 0
    for word in words:
        if word in _UNITS:
            current += _UNITS[word]
        elif word in _TENS:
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
    return total + current


def _digits(text: str) -> str:
    """Number words as digits ("five hundred" → "500"), so a dose is the same dose however it was
    written. A lone "one" is left alone ("one of the")."""

    def _swap(match: re.Match[str]) -> str:
        words = [w for w in re.split(r"[\s-]+", match.group(0).lower()) if w != "and"]
        value = _run_value(words)
        if value is None or words == ["one"]:
            return match.group(0)
        return str(value)

    return _NUMBER_RUN.sub(_swap, text)


def _stem(word: str) -> str:
    """A crude stem — inflection must not read as a lost term ("Increasing" == "increased")."""
    word = word.lower().removesuffix("'s")
    for suffix in ("ing", "ed", "ly", "es", "s"):
        if word.endswith(suffix) and len(word) - len(suffix) >= 4 and not word.endswith("ss"):
            word = word[: -len(suffix)]
            break
    if len(word) > 4 and word.endswith("e"):
        word = word[:-1]
    return word


def _is_code(token: str) -> bool:
    """ECG, BP, HbA1c, T2DM — two capitals, or letters mixed with digits."""
    capitals = sum(char.isupper() for char in token)
    digits = any(char.isdigit() for char in token)
    return capitals >= 2 or (digits and any(char.isalpha() for char in token))


def _plain(text: str) -> str:
    """The text without citations / placeholders (``[S4 E2]``, ``[PATIENT_NAME]``), with the known
    clinic misspellings corrected the way the post-pass corrects them."""
    return _digits(_corrected_misspellings(_BRACKET.sub(" ", text)))


def _words(text: str) -> set[str]:
    return {_stem(token) for token in _TOKEN.findall(_plain(text))}


def _terms(text: str) -> dict[str, str]:
    """``stem → as written`` for every salient term of ``text``, in order."""
    found: dict[str, str] = {}
    for token in _TOKEN.findall(_plain(text)):
        stem = _stem(token)
        if _is_code(token) or (
            token.isalpha()
            and len(token) >= _MIN_WORD
            and stem not in _FILLER
            and token.lower() not in _FILLER
            and token.lower() not in _NUMBER_WORDS
        ):
            found.setdefault(stem, token)
    return found


def _unwritten(text: str | None) -> bool:
    body = " ".join(_plain(text or "").split()).strip()
    return not body or body == NOT_DISCUSSED_MARKER or bool(_UNWRITTEN.match(body))


# --- grounding ----------------------------------------------------------------------------------


def _block_encounter(block: NotePlanBlock) -> int | None:
    for text in (block.label, block.key):
        if m := _BLOCK_ENCOUNTER.search(text):
            return int(m.group("seq") or m.group("tail"))
    return None


def _current_encounter(plan: NotePlanV1) -> int | None:
    seqs = [encounter.seq for encounter in plan.sources.encounters]
    if not seqs:
        seqs = [
            seq
            for block in plan.blocks
            if block.role in _ENCOUNTER_ROLES and (seq := _block_encounter(block)) is not None
        ]
    return max(seqs, default=None)


def _line_tier(block: NotePlanBlock, line: str, current: int | None) -> Tier:
    if block.role in _CURRENT_ROLES:
        return "current"
    if block.role not in _ENCOUNTER_ROLES:
        return "history"  # the pre-summary / clinic record
    m = _LINE_ENCOUNTER.match(line) or _FACT_ENCOUNTER.search(line)
    seq = int(m.group("seq")) if m else _block_encounter(block)
    return "current" if current is None or seq is None or seq == current else "history"


def _affirmed(line: str) -> str:
    """The line without what a negation denies: each clause is cut at its first negation word."""
    kept: list[str] = []
    for clause in _CLAUSE_STOP.split(_plain(line)):
        m = _NEGATION.search(clause)
        kept.append(clause[: m.start()] if m else clause)
    return " . ".join(kept)


def _values_by_term(text: str) -> dict[tuple[str, str], set[str]]:
    """``(term stem, unit) → values`` for every value a sub-clause of ``text`` states with a term."""
    found: dict[tuple[str, str], set[str]] = {}
    for clause in _CLAUSE_STOP.split(text):
        for part in _SUBCLAUSE_STOP.split(clause):
            numbers = extract_numbers(part)
            for stem in _terms(part):
                for value, unit in numbers:
                    found.setdefault((stem, unit), set()).add(value)
    return found


@dataclass(frozen=True)
class _Grounding:
    """What the plan's input blocks state, affirmed, split by tier."""

    current_words: set[str]
    history_words: set[str]
    current_numbers: set[NumberKey]
    history_numbers: set[NumberKey]
    #: History values a current line states at another value for the same term and unit.
    superseded: set[NumberKey]

    def term(self, stem: str) -> Tier | None:
        if stem in self.current_words:
            return "current"
        return "history" if stem in self.history_words else None

    def number(self, number: NumberKey) -> Tier | None:
        if number in self.current_numbers:
            return "current"
        if number in self.history_numbers and number not in self.superseded:
            return "history"
        return None


def _grounding(plan: NotePlanV1) -> _Grounding:
    current_seq = _current_encounter(plan)
    lines: dict[Tier, list[str]] = {"current": [], "history": []}
    for block in plan.blocks:
        if block.role in _DRAFT_ROLES:
            continue
        for line in block.content.splitlines():
            if line.strip():
                lines[_line_tier(block, line, current_seq)].append(_affirmed(line))
    current_text = "\n".join(lines["current"])
    history_text = "\n".join(lines["history"])
    current_numbers = set(extract_numbers(current_text))
    current_values = _values_by_term(current_text)
    superseded = {
        (value, unit)
        for (stem, unit), values in _values_by_term(history_text).items()
        for value in values
        if (value, unit) not in current_numbers
        and (stem, unit) in current_values
        and value not in current_values[(stem, unit)]
    }
    return _Grounding(
        current_words=_words(current_text),
        history_words=_words(history_text),
        current_numbers=current_numbers,
        history_numbers=set(extract_numbers(history_text)),
        superseded=superseded,
    )


# --- gaps ---------------------------------------------------------------------------------------


def _gap(
    plan: NotePlanV1, key: str, named: Sequence[str], emptied: bool, check_only: bool
) -> CoverageGap:
    """``check_only``: every named item is grounded only in the history (an earlier encounter, the
    clinic record), which may no longer hold — the repair is asked to check it, not to restore it.
    """
    title = plan.heading_title(key)
    terms = ", ".join(named[:_MAX_NAMED])
    where = "the earlier records" if check_only else "the sources"
    if emptied:
        lead = (
            f"{title} was written as not discussed, but {REGRESSION_PHRASE} stated it from {where} "
            f"({terms})."
        )
    else:
        lead = f"{title} no longer states what {REGRESSION_PHRASE} stated from {where}: {terms}."
    if check_only:
        fix = "Check it against the earlier records and write what still holds before signing."
    else:
        fix = "Restore it from the consultation before signing."
    return CoverageGap(kind="ungrounded", section_key=key, detail=f"{lead} {fix}")


def _named(
    terms: Mapping[str, tuple[str, Tier]], numbers: Sequence[tuple[NumberKey, Tier]]
) -> tuple[list[str], bool]:
    """The items a gap names, and whether every one is grounded only in the history."""
    named = [shown for shown, _ in terms.values()]
    named.extend(f"{value} {unit}" for (value, unit), _ in numbers)
    tiers = [tier for _, tier in terms.values()] + [tier for _, tier in numbers]
    return named, bool(tiers) and "current" not in tiers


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
    ground = _grounding(plan)
    note_words = set().union(*(_words(text) for text in current.values())) if current else set()
    note_numbers = {n for text in current.values() for n in extract_numbers(_plain(text))}
    wanted = set(keys)
    gaps: list[CoverageGap] = []
    for heading in plan.headings:
        key = heading.key
        before = previous.get(key)
        if key not in wanted or _unwritten(before):
            continue
        assert before is not None  # noqa: S101 — _unwritten(None) is True
        terms = {
            stem: (shown, tier)
            for stem, shown in _terms(before).items()
            if (tier := ground.term(stem)) is not None
        }
        numbers = [
            (n, tier)
            for n in extract_numbers(_plain(before))
            if (tier := ground.number(n)) is not None
        ]
        if _unwritten(current.get(key, "")):
            named, check_only = _named(terms, numbers)
            if named:
                gaps.append(_gap(plan, key, named, emptied=True, check_only=check_only))
            continue
        # Only what is gone from the WHOLE note: a term the post-pass moved is still stated.
        gone = {stem: item for stem, item in terms.items() if stem not in note_words}
        gone_numbers = [(n, tier) for n, tier in numbers if n not in note_numbers]
        if gone or gone_numbers:
            named, check_only = _named(gone, gone_numbers)
            gaps.append(_gap(plan, key, named, emptied=False, check_only=check_only))
    return gaps


async def regression_guard_enabled() -> bool:
    """The kill switch: OFF only when the platform value is exactly ``false``. Unset, malformed or
    unreadable leaves the guard ON (the descriptor default) — a missing switch never turns a safety
    check off."""
    try:
        value = await regen_sampling._platform_setting(REGRESSION_GUARD_KEY)
    except Exception:  # noqa: BLE001 — an unreadable control plane keeps the guard on
        return True
    return value is not False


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
