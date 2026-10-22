"""TASK-1092 lane NOTE X2 — "no changes to the plan" is false when this visit changed a dose.

e2e r17 rerun, revisit: v1 and v2 stated "No changes to the plan were made based on Encounter 2."
under Review of Previous Plan & Adherence, while this visit raised metformin to 1000 mg ("I am
increasing Metformin to 1000mg twice daily") and started amlodipine ("I am starting amlodipine 5mg
once daily"). The whole regenerate dropped the claim, and the regenerate guard asked for it back
("… no longer states … from the earlier records: changes").

A claim that the plan, the medications or the treatment as a WHOLE did not change is contradicted
when the current encounter changed or started a dosed drug: its ledger carries a ``dose_change``
row (or a critical dose-change fact), or one of its transcript sentences, not a question, names a
dose with a change / start / stop verb. Such a claim is not note content (``postpass``) and is
never lost content (``regen_guard``). A claim about one named drug ("no change to the atorvastatin
dose") or about a finding ("ECG unchanged") is not this claim. Pure; no model call.
"""

from __future__ import annotations

import re

from harness.services.note_plan.models import NotePlanV1

#: The plan as a whole: a regimen word, optionally qualified ("the treatment plan").
_REGIMEN = (
    r"(?:(?:the|her|his|their|current|previous|overall|treatment|management|medication|"
    r"medical)\s+)*(?:plan|medications?|medicines?|treatment|management|regimen|therapy|"
    r"prescriptions?)"
)
_CHANGE_NOUN = r"(?:changes?|modifications?|adjustments?|alterations?)"
_MADE = r"(?:(?:were|was|have been|has been|had been)\s+)?(?:made|done|needed|required)"
#: "No changes to the plan (were made …)", "No change in the treatment plan", "The plan remains
#: unchanged", "Medications were unchanged", and a bare "No changes were made."
NO_CHANGE_CLAIM = re.compile(
    rf"\bno\s+(?:further\s+|new\s+)?{_CHANGE_NOUN}\s+(?:{_MADE}\s+)?(?:to|in|of)\s+{_REGIMEN}\b"
    rf"|\b{_REGIMEN}\s+(?:(?:was|were|is|are|has been|have been|remains?|remained)\s+)?"
    rf"(?:unchanged|(?:kept\s+)?the\s+same|not\s+changed)\b"
    rf"|^\W*no\s+(?:further\s+)?{_CHANGE_NOUN}\s+{_MADE}\W*$",
    re.IGNORECASE,
)

_LAST_TRANSCRIPT = re.compile(r"^Encounter (?P<seq>\d+) transcript\b")
_LEAD_LABEL = re.compile(r"^\s*\[[^\]]*\]\s*")
_LEDGER_DOSE_CHANGE = re.compile(r"^\s*E(?P<seq>\d+)-F\d+\s+dose_change:", re.IGNORECASE)
_DOSE = re.compile(
    r"\d+(?:[.,]\d+)?\s*(?:mg|mcg|g|ml|iu|units?|milligrams?|micrograms?|grams?)\b", re.IGNORECASE
)
_CHANGE_VERB = re.compile(
    r"\b(?:increas|decreas|reduc|rais|lower|chang|switch|titrat|start|begin|began|initiat|add|"
    r"stop|discontinu|doubl|halv)\w*",
    re.IGNORECASE,
)
_SENTENCE = re.compile(r"[^.!?]+[.!?]?")
_SENTENCE_SPLIT = re.compile(r"(?<=[.!?])\s+")


def is_no_change_claim(sentence: str) -> bool:
    """``sentence`` claims the plan / medications / treatment did not change."""
    return bool(NO_CHANGE_CLAIM.search(re.sub(r"\[[^\]]*\]", " ", sentence)))


def plan_changed_today(plan: NotePlanV1) -> bool:
    """The current (last) encounter changed or started a dosed drug."""
    current: int | None = None
    blocks = []
    for block in plan.blocks:
        if block.role == "encounter_transcript" and (m := _LAST_TRANSCRIPT.match(block.label)):
            seq = int(m.group("seq"))
            blocks.append((seq, block.content))
            current = seq if current is None else max(current, seq)
    if current is None:
        return False
    for fact in plan.coverage.critical_facts or []:
        if fact.kind == "dose_change" and fact.encounter_seq == current:
            return True
    for block in plan.blocks:
        if block.role == "encounter_ledger":
            for row in block.content.splitlines():
                if (m := _LEDGER_DOSE_CHANGE.match(row)) and int(m.group("seq")) == current:
                    return True
    for seq, content in blocks:
        if seq != current:
            continue
        for row in content.splitlines():
            for sentence in _SENTENCE.findall(_LEAD_LABEL.sub("", row)):
                if sentence.rstrip().endswith("?"):
                    continue
                if _DOSE.search(sentence) and _CHANGE_VERB.search(sentence):
                    return True
    return False


def without_no_change_claims(text: str) -> str:
    """``text`` without its no-change sentences (plain sentence split; for comparison only)."""
    kept: list[str] = []
    for line in text.split("\n"):
        sentences = [s for s in _SENTENCE_SPLIT.split(line) if not is_no_change_claim(s)]
        kept.append(" ".join(sentences))
    return "\n".join(kept)
