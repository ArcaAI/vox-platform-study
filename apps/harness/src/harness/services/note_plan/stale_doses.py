"""TASK-1079 round 17 (F1, SAFETY) — a stored note never states a replaced dose as current.

e2e r16 (scripted revisit, whole regenerate v3): "Current medications include Metformin 500 mg BD
for diabetes and Atorvastatin 10 mg at night [S20 E1]" was stored although this visit raised
metformin to 1000 mg. The coverage check saw it (``coverage._stale_dose_gaps``: "states metformin
500 mg as current; this visit changed it to 1000 mg") and the regenerate's one repair left it in;
the post-pass's "since increased" rule (``postpass._superseded_dose_as_earlier``) reads a change only
off a ``dose_change`` fact, and this visit's ledger carried the new dose as a ``medication`` fact.

After the repair and the write-backs, every sentence of a written section that the coverage check
itself calls stale is marked as replaced, in place: the drug's own part of the sentence gains
"(since increased to 1000 mg)" — the change word and the current dose the check reads as "the
sentence states the change" — and a leading "Current" goes. The old dose stays as history, never as
current; nothing else of the sentence changes, and no model is called. Detection is the coverage
check's own (same current doses, same earlier doses, same exemptions: a history word, a date, a
dated record label, a history-only citation), so a sentence is marked exactly when it would raise
the safety gap, and that gap closes (:func:`drop_closed_gaps`).
"""

from __future__ import annotations

import re
from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass

from harness.services.note_plan.coverage import (
    _ANY_BRACKET,
    _DRUG_DOSE,
    _RECORD_BLOCK_LABEL,
    _RECORD_CITATION,
    _TRANSCRIPT_CITATION,
    NumberKey,
    _block_names,
    _current_doses,
    _earlier_doses,
    _normalise,
    _ordered,
    _source_texts,
    _stale_dose_gaps,
    cut_off_labels,
    superseded_facts,
    whole_numbers,
)
from harness.services.note_plan.models import CoverageGap, CoverageResultV1, NotePlanV1
from harness.services.note_plan.normalise import canonical_number, canonical_unit

#: A sentence ends at a stop before the next one (the coverage check's own split, line by line).
_SENTENCE_SPLIT = re.compile(r"((?<=[.!?])\s+)")
#: Where one drug's part of a sentence ends: "… BD for diabetes| and Atorvastatin …", "…|, …",
#: "…|; …", "…| [S20 E1]", "…|." — a decimal point or a thousands separator is not an end.
_PART_END = re.compile(r"\s+and\s+|,\s|;|\s*\[|[.!?](?=\s|$)|$", re.IGNORECASE)
#: A sentence's own claim that what it lists is current ("Current medications include …").
_CURRENT_LEAD = re.compile(r"^(?P<lead>\s*(?:[-*•]\s*)?)(?:current(?:ly)?|presently)\s+", re.I)


@dataclass(frozen=True)
class _Doses:
    current: Mapping[str, frozenset[NumberKey]]
    earlier: Mapping[str, set[NumberKey]]


def _facts_context(plan: NotePlanV1) -> tuple[dict[str, list[str]], dict[str, str]]:
    """The source texts and the superseded ledger facts, read as ``check_coverage`` reads them."""
    texts, _ = _source_texts(plan)
    cut = cut_off_labels(plan)
    facts = [
        whole_numbers(fact, texts)
        for fact in plan.coverage.critical_facts or []
        if not (cut and fact.citations and set(fact.citations) <= cut)
    ]
    return texts, superseded_facts(facts, texts)


def stale_dose_details(
    plan: NotePlanV1, sections: Mapping[str, str], keys: Sequence[str]
) -> list[str]:
    """The details of the coverage check's "states <drug> <dose> as current" gaps on ``keys``.
    Without a fact ledger the current doses are the transcripts' (``coverage._current_doses``)."""
    texts, superseded = _facts_context(plan)
    checked = _ordered(plan, [key for key in keys if key in sections])
    gaps = _stale_dose_gaps(plan, sections, checked, texts, superseded, _block_names(plan))
    return [gap.detail for gap in gaps]


def _doses(plan: NotePlanV1) -> _Doses:
    texts, superseded = _facts_context(plan)
    current = _current_doses(plan, superseded, texts)
    return _Doses(
        current={drug: frozenset(entry.doses) for drug, entry in current.items()},
        earlier=_earlier_doses(plan, current),
    )


def _value(number: str) -> float:
    try:
        return float(number)
    except ValueError:
        return 0.0


def _since(dose: NumberKey, current: Collection[NumberKey]) -> str:
    """ " (since increased to 1000 mg)" — the current dose in the stale dose's unit when one is."""
    same = sorted(d for d in current if d[1] == dose[1])
    new = same[0] if same else sorted(current)[0]
    verb = "changed"
    if same:
        verb = "increased" if _value(new[0]) > _value(dose[0]) else "decreased"
    return f" (since {verb} to {new[0]} {new[1]})"


def _mark_sentence(sentence: str, doses: _Doses) -> str:
    """``sentence`` with each drug it states at a replaced dose marked after that drug's part."""
    plain = _normalise(_ANY_BRACKET.sub(" ", sentence))
    stale: dict[str, NumberKey] = {}
    for m in _DRUG_DOSE.finditer(plain):
        drug = m.group("drug")
        dose = (canonical_number(m.group("value")), canonical_unit(m.group("unit")))
        if drug in doses.current and dose in doses.earlier.get(drug, ()):
            stale.setdefault(drug, dose)
    inserts: list[tuple[int, str]] = []
    first: int | None = None
    for drug, dose in stale.items():
        named = re.search(rf"(?<![\w-]){re.escape(drug)}(?![\w-])", sentence, re.IGNORECASE)
        if named is None:
            continue
        end = _PART_END.search(sentence, named.end())
        at = end.start() if end else len(sentence)
        inserts.append((at, _since(dose, doses.current[drug])))
        first = named.start() if first is None else min(first, named.start())
    if not inserts:
        return sentence
    for at, text in sorted(inserts, reverse=True):
        sentence = f"{sentence[:at]}{text}{sentence[at:]}"
    lead = _CURRENT_LEAD.match(sentence)
    if lead and first is not None and lead.end() <= first:
        rest = sentence[lead.end() :]
        sentence = f"{lead.group('lead')}{rest[:1].upper()}{rest[1:]}"
    return sentence


def _mark_section(plan: NotePlanV1, key: str, text: str, doses: _Doses) -> str:
    """Each sentence of ``text`` the check calls stale on its own (read under its record block's
    label, as the check reads it) marked; separators and lines kept."""
    lines: list[str] = []
    for line in text.split("\n"):
        parts = _SENTENCE_SPLIT.split(line)
        label: str | None = None
        for index in range(0, len(parts), 2):
            sentence = parts[index]
            if not sentence.strip():
                continue
            if m := _RECORD_BLOCK_LABEL.match(sentence):
                label = m.group("label")
            elif label is not None and (
                _TRANSCRIPT_CITATION.search(sentence) or not _RECORD_CITATION.search(sentence)
            ):
                label = None
            read = sentence if label is None or m else f"{label}: {sentence}"
            if stale_dose_details(plan, {key: read}, [key]):
                parts[index] = _mark_sentence(sentence, doses)
        lines.append("".join(parts))
    return "\n".join(lines)


def mark_stale_doses(
    plan: NotePlanV1, sections: Mapping[str, str], keys: Sequence[str]
) -> tuple[dict[str, str], set[str]]:
    """The sections of ``keys`` whose stale-dose sentences were marked as replaced, and the details
    of the coverage gaps that marking closed. A section is changed only when a gap closes."""
    doses: _Doses | None = None
    changed: dict[str, str] = {}
    closed: set[str] = set()
    for key in _ordered(plan, [key for key in keys if sections.get(key)]):
        text = sections[key]
        before = set(stale_dose_details(plan, {key: text}, [key]))
        if not before:
            continue
        doses = doses or _doses(plan)
        marked = _mark_section(plan, key, text, doses)
        gone = before - set(stale_dose_details(plan, {key: marked}, [key]))
        if marked != text and gone:
            changed[key] = marked
            closed |= gone
    return changed, closed


def drop_closed_gaps(coverage: CoverageResultV1, closed: Collection[str]) -> CoverageResultV1:
    """``coverage`` without the stale-dose gaps :func:`mark_stale_doses` closed."""
    if not closed:
        return coverage
    gaps = [gap for gap in coverage.gaps if gap.detail not in closed]
    if len(gaps) == len(coverage.gaps):
        return coverage
    status = coverage.status
    if status != "unchecked":
        status = "gaps" if gaps else "complete"
    return coverage.model_copy(update={"status": status, "gaps": gaps})


#: Every stale-dose gap's detail carries this phrase (``coverage._stale_dose_gaps``); the gateway's
#: coverage-gap categoriser reads it as a medication gap.
STALE_PHRASE = "as current; this visit changed it to"


def settle_unchecked_stale_doses(
    plan: NotePlanV1, coverage: CoverageResultV1, sections: Mapping[str, str], keys: Sequence[str]
) -> CoverageResultV1:
    """TASK-1092 w4a F1 — an UNCHECKED coverage (no fact ledger) is never re-checked after the
    post-pass, so its stale-dose gaps are settled here on the note as it is stored: a gap the stored
    note no longer has goes, one it has is reported once."""
    if coverage.status != "unchecked":
        return coverage
    now = stale_dose_details(plan, sections, keys)
    kept = [gap for gap in coverage.gaps if STALE_PHRASE not in gap.detail or gap.detail in now]
    reported = {gap.detail for gap in kept}
    added = [
        CoverageGap(kind="ungrounded", section_key=key, detail=detail)
        for key in keys
        for detail in stale_dose_details(plan, sections, [key])
        if detail not in reported
    ]
    gaps = [*kept, *added]
    if gaps == list(coverage.gaps):
        return coverage
    return coverage.model_copy(update={"gaps": gaps})
