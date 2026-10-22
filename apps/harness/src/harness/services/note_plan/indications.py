"""TASK-1079 round 17 (F6) — a drug is never written with another drug's indication.

e2e r16 scripted revisit: "Because the sugars are high, I am increasing Metformin to 1000mg twice
daily" (S68), then "For the blood pressure, I am starting amlodipine 5mg once daily" (S69). The
note wrote "Increasing Metformin to 1000mg twice daily [S68 E2] for the blood pressure" (v1) and
"Increasing Metformin to 1,000 milligrams twice daily for blood pressure." (v3): one plan item's
indication on the other.

A clause of a written section that names exactly ONE drug and gives it an indication ("for the
blood pressure") is checked against the sources (every input block but the previous AI draft):

* the drug's own source sentences state that condition → left alone;
* no source sentence ties the condition to ANOTHER drug either → left alone (no evidence);
* otherwise the indication is the other drug's: it is replaced by the drug's own indication when
  its source sentences state exactly one in the same "for <condition>" form (a ledger row "Metformin
  500 mg twice a day for diabetes"), else the "for …" phrase is dropped.

The drugs are the ledger's (``coverage._current_doses``, the coverage check's own reading). The
condition lexicon below is a lexicon of the CHECK, not configuration: it only decides which "for …"
phrase names a condition and which words state the same one ("sugars" is diabetes, "BP" is blood
pressure); it never supplies text. Pure; no model call.

TASK-1092 w4a (D5, e2e r19) — the whole regenerate wrote "Metformin increased to 1000mg twice daily
for blood pressure control [S64 E2]" where v1 had "… due to high sugars [S64 E2]", and nothing
caught it: the fact ledger was never produced, so the drug list (the ledger's) was empty and the
guard stood down. Without a ledger the drugs are the transcripts' (``coverage._current_doses``).
On a regenerate the previous version is read too: a wrong indication is replaced by the one the
previous version gave the same drug ("due to high sugars", "for diabetes"), when the drug's own
source sentences state that condition; and :func:`indication_regressions` names a drug the
regenerate gave an indication its sources do not, where the previous version gave it its own — a
regression the guard (``regen_guard``) reports when this repair could not make it.
"""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field

from harness.services.note_plan.coverage import (
    _ANY_BRACKET,
    _current_doses,
    _normalise,
    _source_texts,
    superseded_facts,
    whole_numbers,
)
from harness.services.note_plan.models import NotePlanV1

#: Condition → the words that name it. Small and check-only (module docstring).
_CONDITIONS: dict[str, str] = {
    "blood_pressure": r"blood[\s-]+pressures?|\bbp\b|hypertensi\w*",
    "diabetes": r"diabet\w*|(?:blood\s+)?sugars?|glucose|glyc(?:a)?emi\w*|hba1c",
    "cholesterol": r"cholesterol|lipids?|dyslipid\w*|hyperlipid\w*",
}
_CONDITION = re.compile(
    "|".join(rf"(?P<{name}>(?<![\w-])(?:{words})(?![\w-]))" for name, words in _CONDITIONS.items()),
    re.IGNORECASE,
)
#: "for the blood pressure", "for his high sugars", "for type 2 diabetes control" — never after
#: "not" ("is not for blood pressure").
_INDICATION = re.compile(
    r"(?<!\bnot\s)\bfor\s+(?:(?:the|his|her|their|your|my|its|high|raised|elevated|"
    r"type\s*(?:1|2|i|ii))\s+)*(?P<condition>"
    + "|".join(f"(?:{words})" for words in _CONDITIONS.values())
    + r")(?:\s+control)?(?![\w-])",
    re.IGNORECASE,
)
#: TASK-1092 w4a — an indication as a previous version may have written it: "for …", "due to …",
#: "because of …" ("due to high sugars").
_REASON = re.compile(
    r"(?<!\bnot\s)\b(?:for|due\s+to|because\s+of)\s+(?:(?:the|his|her|their|your|my|its|high|"
    r"raised|elevated|poorly\s+controlled|uncontrolled|type\s*(?:1|2|i|ii))\s+)*(?P<condition>"
    + "|".join(f"(?:{words})" for words in _CONDITIONS.values())
    + r")(?:\s+control)?(?![\w-])",
    re.IGNORECASE,
)
#: Where a clause ends inside a sentence: one item of a plan list per clause.
_CLAUSE = re.compile(r"(,\s+|;\s+)")
_SENTENCE = re.compile(r"(?<=[.!?])\s+")
_DRAFT_ROLES = frozenset({"draft_ai", "draft_clinician"})


@dataclass
class _Evidence:
    """Per drug, the conditions its source sentences state, and its own "for …" phrases."""

    conditions: dict[str, set[str]] = field(default_factory=dict)
    phrases: dict[str, dict[str, str]] = field(default_factory=dict)


def _condition_of(text: str) -> str | None:
    m = _CONDITION.search(text)
    return next((name for name, value in m.groupdict().items() if value), None) if m else None


def _conditions_in(text: str) -> set[str]:
    return {
        name for m in _CONDITION.finditer(text) for name, value in m.groupdict().items() if value
    }


def _names(drug: str, text: str) -> bool:
    return re.search(rf"(?<![\w-]){re.escape(drug)}(?![\w-])", text) is not None


def _drugs(plan: NotePlanV1) -> list[str]:
    texts, _ = _source_texts(plan)
    facts = [whole_numbers(fact, texts) for fact in plan.coverage.critical_facts or []]
    return sorted(_current_doses(plan, superseded_facts(facts, texts), texts))


def _evidence(plan: NotePlanV1, drugs: Sequence[str]) -> _Evidence:
    evidence = _Evidence()
    for block in plan.blocks:
        if block.role in _DRAFT_ROLES:
            continue
        for line in block.content.splitlines():
            for sentence in _SENTENCE.split(_ANY_BRACKET.sub(" ", line)):
                plain = _normalise(sentence)
                named = [drug for drug in drugs if _names(drug, plain)]
                if not named:
                    continue
                conditions = _conditions_in(sentence)
                phrases = {
                    condition: m.group(0).lower()
                    for m in _INDICATION.finditer(sentence)
                    if (condition := _condition_of(m.group("condition")))
                }
                for drug in named:
                    evidence.conditions.setdefault(drug, set()).update(conditions)
                    if len(named) == 1:
                        evidence.phrases.setdefault(drug, {}).update(phrases)
    return evidence


def _clauses(text: str) -> list[str]:
    return [
        part
        for line in text.split("\n")
        for sentence in _SENTENCE.split(line)
        for index, part in enumerate(_CLAUSE.split(sentence))
        if index % 2 == 0
    ]


def _one_drug(clause: str, drugs: Sequence[str]) -> str | None:
    plain = _normalise(_ANY_BRACKET.sub(" ", clause))
    named = [drug for drug in drugs if _names(drug, plain)]
    return named[0] if len(named) == 1 else None


def _previous_reasons(
    previous: Mapping[str, str], drugs: Sequence[str], evidence: _Evidence
) -> dict[str, str]:
    """Per drug, the indication the previous version gave it AS WRITTEN ("due to high sugars"),
    when the drug's own source sentences state that condition."""
    found: dict[str, str] = {}
    for text in previous.values():
        for clause in _clauses(text or ""):
            drug = _one_drug(clause, drugs)
            if drug is None or drug in found:
                continue
            for m in _REASON.finditer(clause):
                condition = _condition_of(m.group("condition"))
                if condition is not None and condition in evidence.conditions.get(drug, set()):
                    found[drug] = m.group(0)
                    break
    return found


def _repaired_clause(
    clause: str,
    drugs: Sequence[str],
    evidence: _Evidence,
    previous: Mapping[str, str] | None = None,
) -> str:
    drug = _one_drug(clause, drugs)
    if drug is None:
        return clause
    own = evidence.conditions.get(drug, set())
    for m in reversed(list(_INDICATION.finditer(clause))):
        condition = _condition_of(m.group("condition"))
        if condition is None or condition in own:
            continue
        others = (other for other in drugs if other != drug)
        if not any(condition in evidence.conditions.get(other, ()) for other in others):
            continue
        stated = {c: p for c, p in evidence.phrases.get(drug, {}).items() if c in own}
        if previous and drug in previous:
            clause = f"{clause[: m.start()]}{previous[drug]}{clause[m.end() :]}"
        elif len(stated) == 1:
            clause = f"{clause[: m.start()]}{next(iter(stated.values()))}{clause[m.end() :]}"
        else:
            start = m.start()
            while start > 0 and clause[start - 1].isspace():
                start -= 1
            clause = f"{clause[:start]}{clause[m.end() :]}"
    return clause


def _repaired(
    text: str,
    drugs: Sequence[str],
    evidence: _Evidence,
    previous: Mapping[str, str] | None = None,
) -> str:
    lines: list[str] = []
    for line in text.split("\n"):
        sentences = _SENTENCE.split(line)
        separators = _SENTENCE.findall(line)
        out: list[str] = []
        for sentence in sentences:
            parts = _CLAUSE.split(sentence)
            for index in range(0, len(parts), 2):
                parts[index] = _repaired_clause(parts[index], drugs, evidence, previous)
            out.append("".join(parts))
        rebuilt = out[0]
        for separator, sentence in zip(separators, out[1:], strict=True):
            rebuilt += separator + sentence
        lines.append(rebuilt)
    return "\n".join(lines)


def guard_indications(
    plan: NotePlanV1,
    sections: Mapping[str, str],
    keys: Sequence[str],
    previous: Mapping[str, str] | None = None,
) -> dict[str, str]:
    """The sections of ``keys`` whose drug was written with another drug's indication, repaired
    (module docstring). ``previous`` — a regenerate's previous version: the indication it gave the
    drug, when the drug's sources state it, is the repair. Only changed sections are returned."""
    wanted = [key for key in keys if sections.get(key) and _INDICATION.search(sections[key])]
    if not wanted:
        return {}
    drugs = _drugs(plan)
    if len(drugs) < 2:
        return {}
    evidence = _evidence(plan, drugs)
    reasons = _previous_reasons(previous, drugs, evidence) if previous else {}
    changed: dict[str, str] = {}
    for key in wanted:
        repaired = _repaired(sections[key], drugs, evidence, reasons)
        if repaired != sections[key]:
            changed[key] = repaired
    return changed


@dataclass(frozen=True)
class IndicationRegression:
    """A drug a section now gives an indication its sources do not, where the previous version
    gave it its own."""

    key: str
    drug: str
    written: str
    previous: str


def indication_regressions(
    plan: NotePlanV1,
    previous: Mapping[str, str],
    current: Mapping[str, str],
    keys: Sequence[str],
) -> list[IndicationRegression]:
    """TASK-1092 w4a D5 — per section of ``keys``, each drug whose clause there states an indication
    (any form) no source sentence of the drug states, while the previous version of the SAME section
    gave the drug one its sources do state."""
    if not previous:
        return []
    drugs = _drugs(plan)
    if not drugs:
        return []
    evidence = _evidence(plan, drugs)
    found: list[IndicationRegression] = []
    for key in keys:
        before = _previous_reasons({key: previous.get(key, "")}, drugs, evidence)
        if not before:
            continue
        seen: set[str] = set()
        for clause in _clauses(current.get(key, "") or ""):
            drug = _one_drug(clause, drugs)
            if drug is None or drug not in before or drug in seen:
                continue
            own = evidence.conditions.get(drug, set())
            for m in _REASON.finditer(clause):
                condition = _condition_of(m.group("condition"))
                if condition is not None and condition not in own:
                    found.append(IndicationRegression(key, drug, m.group(0), before[drug]))
                    seen.add(drug)
                    break
    return found
