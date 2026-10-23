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

TASK-1079 round 12 — e2e r12b showed the small model's repair answer leaving the lost statement out
again ("Sugars are high", a dated clinic record). After the repair, ``restore_lost_statements``
writes the previous version's statement back into the same section as that version wrote it
(citations and dated label included) when every term and value it states is still grounded — never
draft-only, never a superseded value — and a history-only statement carries its dated label. What
it cannot write back stays a gap.

TASK-1079 round 13 — e2e r13 v2/v3 repeated the penicillin allergy as lower-case fragments
("reaction: gives them a rash [S5 E1]. the patient is allergic …") beside the regenerate's own
"Allergies: Penicillin (rash)": the fact was still stated in other words. "Allergic" is "allergy"
and "reaction" a label word; a statement that also restates a term or value its section already
states is never written back (what it lost stays a gap); a sentence ends at a stop before a
lower-case word, a lower-case ``;`` part continues its clause, and what is written back is
capitalised. "Blood pressure" is "BP" and a ratio reading ("142/90") is a value, so an earlier
encounter's reading this visit superseded is never restored into the examination; a ledger chunk
citing only an earlier encounter is history; and a dose a change names as changed FROM ("increased
from 500 mg to 1000 mg") — or one a critical dose-change fact of this visit supersedes — is never
this visit's.

TASK-1079 round 17 — e2e r16 v3 stated "Current medications include Metformin 500 mg BD" though
this visit raised it to 1000 mg. A dose is superseded per DRUG, not per number: a current
"Paracetamol 500 mg" never makes metformin's old 500 mg current again, so a statement stating a
drug at a dose this visit replaced is never written back and its words are never named in a gap
(the repair would write the old dose back). A unit spelled as a word ("milligrams") is no term, so
"Metformin 1,000 milligrams" supersedes nothing but metformin. A ledger fact id ("E1-F24", a row
prefix "E1-F24 plan:") is never content: v3's gap named "E1-F24" as lost and the repair echoed it.

TASK-1092 lane N2 X3 — e2e r17 rerun, section regenerate of Plan of Care – Current: the guard reported
"increased, Referral, ground" lost. "Referral" is the action ``refer`` (the regenerate still wrote
"referring the patient for a treadmill stress test"), never a lost term; and v1's diet / walking advice
("… walk 30 minutes daily on flat ground …") was never written back because the regenerate's "Lasts more
than 15 minutes" made it read as already stated — a duration's unit word is no term, as a dose's is not.
("increased" is the post-pass's: "Continue … Metformin 1000 milligrams" is reworded to the change.)

TASK-1092 lane NOTE X2 — e2e r17 rerun: v1 / v2 stated "No changes to the plan were made based on
Encounter 2." though this visit raised metformin and started amlodipine; the whole regenerate dropped
it and the guard asked for it back ("… from the earlier records: changes"). A claim that the plan did
not change, contradicted by this visit's own dose changes (``no_change_claims``), is never part of
what the previous version "stated": it is neither a gap nor written back.

TASK-1092 wave-3 lane B N2 — e2e r18, section regenerate of Plan of Care – Current: v2 dropped all
four medication orders (the metformin increase, amlodipine started, aspirin and atorvastatin
continued) and kept the diet / fruit / referral lines. Every drug was still named in Treatment History,
so the whole-note term diff read nothing as lost but "control", as a history-only check. A plan's
order is not "still stated" because another section names the drug: a drug the previous plan
ordered WITH A DOSE (current, never superseded) that the plan no longer names is a lost order — a
``with a dose`` gap (the gateway reads that as a medication gap, safety-critical) asked to be
restored, and :func:`restore_lost_statements` writes the order back as the previous version wrote
it.

TASK-1092 wave-3 lane B N10 — e2e r18: encounter 2's FIRST note was guarded against encounter 1's
note (the gateway cuts ``previousSections`` from the consultation's latest note version), and asked
for encounter 1's safety net back ("… important, sweaty, straight"). A previous version that cites
only earlier encounters while this plan has a later current one is an earlier encounter's note,
never this encounter's baseline: nothing is compared or written back.

The guard has a kill switch, ``notePlan.regenerate.regressionGuard`` (default ON), read like the
other ``notePlan.regenerate.*`` keys (``regen_sampling.py``).
"""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Literal

from harness.services.note_plan import regen_sampling
from harness.services.note_plan.coverage import (
    _DOSE_CHANGE,
    _DOSE_UNITS,
    _DRUG_DOSE,
    NumberKey,
    _current_doses,
    _normalise,
    _source_texts,
    extract_numbers,
    strip_unknown_citations,
    superseded_facts,
    whole_numbers,
)
from harness.services.note_plan.indications import IndicationRegression, indication_regressions
from harness.services.note_plan.merge import NOT_DISCUSSED_MARKER
from harness.services.note_plan.models import (
    CoverageGap,
    CoverageResultV1,
    NotePlanBlock,
    NotePlanV1,
)
from harness.services.note_plan.no_change_claims import (
    plan_changed_today,
    without_no_change_claims,
)
from harness.services.note_plan.normalise import canonical_number, canonical_unit
from harness.services.note_plan.number_words import NUMBER_WORDS as _NUMBER_WORDS
from harness.services.note_plan.number_words import digits as _digits
from harness.services.note_plan.postpass import (
    _DEMOGRAPHICS_TITLE,
    _IDENTITY_TEXT,
    _corrected_misspellings,
)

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
        "medication", "medications", "medicine", "medicines",
        # TASK-1079 r17 — a unit written as a word is the value's unit, never a term of its own.
        "milligram", "milligrams", "microgram", "micrograms", "millilitre", "millilitres",
        "milliliter", "milliliters",
        # TASK-1092 lane N2 X3 — so is a duration's ("walk 30 minutes"): the section regenerate's
        # "Lasts more than 15 minutes" made v1's dropped diet advice read as already stated.
        "minute", "minutes", "second", "seconds", "months",
    }
)  # fmt: skip

#: TASK-1092 w5a D9 — generic words a writer adds around a record's statement ("until results are
#: available from recent tests", "diet control"): never an earlier record's term of its own. A gap
#: asking the clinician to "check against the earlier records: control, available, recent" checks
#: nothing (e2e r19 rerun). Read as stems (:data:`_GENERIC_RECORD_STEMS`); a lexicon of the check,
#: not a setting.
_GENERIC_RECORD_WORDS = (
    "available", "availability", "control", "controlled", "recent", "recently", "overall",
    "general", "usual",
)  # fmt: skip

#: Action verbs (stems) and section-label vocabulary: a clinician or the writer rephrases these
#: freely ("Sending for ECG" → "ECG was ordered"), and a heading word names a place in the note, not
#: a clinical statement. Only clinical nouns and values count as content.
_NON_CONTENT = frozenset(
    {
        "send", "order", "start", "begin", "give", "take", "advis", "arrang", "schedul", "book",
        "refer", "prescrib", "recommend", "suggest", "plan", "check", "repeat", "perform",
        "carri", "undergo", "provid", "organis", "organiz", "request", "ask", "tell", "told",
        "complaint", "examination", "assessment", "diagnosis", "investigation", "history",
        "objective", "subjective", "finding", "update", "summary", "adherence", "response",
        "reaction",
    }
)  # fmt: skip

#: TASK-1079 r13 — words that state the same fact as another stem: "allergic to penicillin" is the
#: allergy "Allergies: Penicillin" states (e2e r13 v2 wrote the allergy back three times because
#: "allergic" read as lost). A lexicon of the check, not a setting.
_SAME_FACT_STEMS = {
    "allergic": "allergy",
    "hypertensiv": "hypertension",
    "diabetic": "diabet",
    # TASK-1092 lane N2 X3 — "Referral" is "referring" / "referred": the action ``refer``
    # (:data:`_NON_CONTENT`), like "order" / "ordering". e2e r17 rerun: the section regenerate wrote
    # "referring the patient for a treadmill stress test" and the guard reported "Referral" lost.
    "referral": "refer",
    "referr": "refer",
}
#: TASK-1079 r13 — a vital named in words is its code: "Blood pressure 142/90" states the BP.
_VITAL_NAMES = (
    (re.compile(r"\bblood[\s-]+pressures?\b", re.IGNORECASE), "BP"),
    (re.compile(r"\b(?:heart|pulse)[\s-]+rates?\b", re.IGNORECASE), "HR"),
)
#: TASK-1079 r13 — a reading written as a ratio ("BP 142/90", "150/95 mmHg"); the shared number
#: grammar reads none, so a BP was invisible to the guard. Not a date ("14/11/2025").
_RATIO = re.compile(r"(?<![\d/.])(?P<a>\d{2,3})\s*/\s*(?P<b>\d{2,3})(?![\d/])")
_RATIO_UNIT = "mmHg"
#: TASK-1079 r13 — the dose a change names as the one it changed FROM ("Metformin increased from
#: 500 mg to 1000 mg"): the superseded value, never this visit's.
_CHANGED_FROM = re.compile(r"\bfrom\s+(?P<span>[^.;,]*?)(?=\s+to\b|[.;,]|$)", re.IGNORECASE)
#: A citation bracket naming its encounter(s): "[S8 E1]", "[S16 E2, S7 E1]".
_CITED_ENCOUNTER = re.compile(r"\bE(?P<seq>\d+)\b(?!-F)")
#: TASK-1079 r17 — a ledger fact id, with the row kind a copied ledger row carries ("E1-F24 plan:").
_FACT_ID = re.compile(r"\bE\d+-F\d+\b(?:\s+[a-z_]+:)?\s*")

#: TASK-1092 w3b N2 — the current plan of care: the section the visit's orders belong in.
_PLAN_TITLE = re.compile(r"\bplan\b", re.IGNORECASE)
_NOT_CURRENT_PLAN_TITLE = re.compile(r"\bprevious|\bfollow", re.IGNORECASE)
#: Every lost-order gap's detail carries this phrase: the gateway's coverage-gap categoriser reads
#: an ``ungrounded`` gap "with a dose" as a medication gap (safety-critical).
ORDER_PHRASE = "with a dose"

Tier = Literal["current", "history"]


def _stem(word: str) -> str:
    """A crude stem — inflection must not read as a lost term ("Increasing" == "increased")."""
    word = word.lower().removesuffix("'s")
    if word.endswith("ies") and len(word) >= 6:
        return word[:-3] + "y"  # "Allergies" == "Allergy"
    for suffix in ("ing", "ed", "ly", "es", "s"):
        if word.endswith(suffix) and len(word) - len(suffix) >= 4 and not word.endswith("ss"):
            word = word[: -len(suffix)]
            break
    if len(word) > 4 and word.endswith("e"):
        word = word[:-1]
    return _SAME_FACT_STEMS.get(word, word)


_GENERIC_RECORD_STEMS = frozenset(_stem(word) for word in _GENERIC_RECORD_WORDS)


def _is_code(token: str) -> bool:
    """ECG, BP, HbA1c, T2DM — two capitals, or letters mixed with digits."""
    capitals = sum(char.isupper() for char in token)
    digits = any(char.isdigit() for char in token)
    return capitals >= 2 or (digits and any(char.isalpha() for char in token))


def _plain(text: str) -> str:
    """The text without citations / placeholders (``[S4 E2]``, ``[PATIENT_NAME]``), with the known
    clinic misspellings corrected the way the post-pass corrects them."""
    text = _digits(_corrected_misspellings(_FACT_ID.sub(" ", _BRACKET.sub(" ", text))))
    for name, code in _VITAL_NAMES:
        text = name.sub(code, text)
    return text


def _numbers(text: str) -> list[NumberKey]:
    """Every ``(value, unit)`` of ``text`` (already plain): the shared grammar's, and each ratio
    reading as ``("142/90", "mmHg")``."""
    found = extract_numbers(text)
    found.extend((f"{m.group('a')}/{m.group('b')}", _RATIO_UNIT) for m in _RATIO.finditer(text))
    return list(dict.fromkeys(found))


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
            and stem not in _NON_CONTENT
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


def _cited_chunks(line: str) -> list[str]:
    """The line cut after each citation bracket: "BP 150/95 mmHg [S8 E1], HR 74 bpm [R1]" is two
    readings, each of the encounter its own citation names."""
    return [chunk for chunk in re.split(r"(?<=\])", line) if chunk.strip()]


def _chunk_tier(chunk: str, tier: Tier, current: int | None) -> Tier:
    """TASK-1079 r13 — a chunk whose citations name only earlier encounters is history, whatever
    block carries it (the Today ledger's "Vitals stated in Encounter 1 …: BP 150/95 mmHg [S8 E1]").
    """
    seqs = {
        int(m.group("seq"))
        for bracket in _BRACKET.findall(chunk)
        for m in _CITED_ENCOUNTER.finditer(bracket)
    }
    if current is None or not seqs:
        return tier
    return "current" if current in seqs else "history"


def _without_changed_from(text: str) -> str:
    """``text`` (plain) without the doses a change names as changed FROM ("from 500 mg")."""
    return _CHANGED_FROM.sub(lambda m: " " if _numbers(m.group("span")) else m.group(0), text)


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
            numbers = _numbers(part)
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
    #: TASK-1079 r17 — per drug, the doses its current statement states (the coverage check's own
    #: reading, ``coverage._current_doses``): any other dose of that drug is a superseded one.
    current_doses: Mapping[str, frozenset[NumberKey]]
    #: TASK-1092 w3b N2 — every drug an input states with a dose ("atorvastatin 10 mg"), normalised.
    drugs: frozenset[str] = frozenset()

    def term(self, stem: str) -> Tier | None:
        if stem in self.current_words:
            return "current"
        return "history" if stem in self.history_words else None

    def stale_doses(self, text: str) -> set[NumberKey]:
        """The doses ``text`` states a drug at that its current statement does not ("metformin
        500 mg" when this visit states 1000 mg) — whatever else, of another drug, states 500 mg.
        A dose a change names as the one changed FROM is not stated as the drug's."""
        found: set[NumberKey] = set()
        plain = _without_changed_from(_plain(text))
        for m in _DRUG_DOSE.finditer(_normalise(plain)):
            doses = self.current_doses.get(m.group("drug"))
            dose = (canonical_number(m.group("value")), canonical_unit(m.group("unit")))
            if doses and dose not in doses:
                found.add(dose)
        return found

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
            if not line.strip():
                continue
            tier = _line_tier(block, line, current_seq)
            chunks = _cited_chunks(line) if block.role in _ENCOUNTER_ROLES else [line]
            for chunk in chunks:
                text = _affirmed(chunk)
                if _chunk_tier(chunk, tier, current_seq) == "history":
                    lines["history"].append(text)
                    continue
                # TASK-1079 r13 — "increased from 500 mg to 1000 mg": the 500 mg is the value
                # this visit changed, read as history (so the current value supersedes it).
                kept = _without_changed_from(text)
                lines["current"].append(kept)
                if kept != text:
                    lines["history"].append(text)
    current_text = "\n".join(lines["current"])
    history_text = "\n".join(lines["history"])
    current_numbers = set(_numbers(current_text))
    current_values = _values_by_term(current_text)
    # TASK-1079 r13 — this visit's ledger dose changes state the current dose of their drug even
    # when the ledger line itself was cut from the plan.
    texts, _ = _source_texts(plan)
    for fact in plan.coverage.critical_facts or []:
        if fact.kind != "dose_change" or fact.encounter_seq not in (current_seq, None):
            continue
        # TASK-1079 r15 — "1,000 mg" read whole, never as the "000" after its separator.
        fact = whole_numbers(fact, texts)
        for stem in {stem for anchor in fact.anchors for stem in _terms(anchor)}:
            for number in fact.numbers:
                if number.unit:
                    current_values.setdefault((stem, number.unit), set()).add(number.value)
    superseded = {
        (value, unit)
        for (stem, unit), values in _values_by_term(history_text).items()
        for value in values
        if (value, unit) not in current_numbers
        and (stem, unit) in current_values
        and value not in current_values[(stem, unit)]
    }
    facts = [whole_numbers(fact, texts) for fact in plan.coverage.critical_facts or []]
    current_doses = _current_doses(plan, superseded_facts(facts, texts), texts)
    drugs = set(current_doses)
    for text in (current_text, history_text):
        drugs.update(m.group("drug") for m in _DRUG_DOSE.finditer(_normalise(text)))
    return _Grounding(
        current_words=_words(current_text),
        history_words=_words(history_text),
        current_numbers=current_numbers,
        history_numbers=set(_numbers(history_text)),
        superseded=superseded,
        current_doses={drug: frozenset(entry.doses) for drug, entry in current_doses.items()},
        drugs=frozenset(drug for drug in drugs if _is_drug_name(drug)),
    )


def _is_drug_name(word: str) -> bool:
    """A word ``_DRUG_DOSE`` read before a dose that can name a drug: not a filler, action or change
    word ("taking 500 mg", "increased 1000 mg"), nor a number word."""
    stem = _stem(word)
    return (
        len(word) >= 4
        and word.isalpha()
        and stem not in _FILLER
        and stem not in _NON_CONTENT
        and word not in _FILLER
        and word not in _NUMBER_WORDS
        and not _DOSE_CHANGE.match(word)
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
            f"Removed from {title}: everything {REGRESSION_PHRASE} stated from {where} ({terms}); "
            "it is now written as not discussed."
        )
    else:
        lead = f"Removed from {title}: {terms}, which {REGRESSION_PHRASE} stated from {where}."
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


def _note_terms(current: Mapping[str, str]) -> tuple[set[str], set[NumberKey]]:
    words = set().union(*(_words(text) for text in current.values())) if current else set()
    numbers = {n for text in current.values() for n in _numbers(_plain(text))}
    return words, numbers


def _stale_only(before: str, ground: _Grounding) -> tuple[set[str], set[NumberKey]]:
    """TASK-1079 r17 — the terms and values ``before`` states only beside a superseded dose, read
    per sub-clause ("Metformin 500 mg BD" of "… 500 mg BD and Atorvastatin 10 mg"): asking the
    repair for them asks it to write the superseded dose back (e2e r16 v3)."""
    stale_terms: set[str] = set()
    stale_numbers: set[NumberKey] = set()
    fresh_terms: set[str] = set()
    fresh_numbers: set[NumberKey] = set()
    for clause in _CLAUSE_STOP.split(_plain(before)):
        for part in _SUBCLAUSE_STOP.split(clause):
            terms, numbers = set(_terms(part)), set(_numbers(part))
            if ground.stale_doses(part):
                stale_terms |= terms
                stale_numbers |= numbers
            else:
                fresh_terms |= terms
                fresh_numbers |= numbers
    return stale_terms - fresh_terms, stale_numbers - fresh_numbers


def _todays_wording(
    before: str, current: int | None, ground: _Grounding, note_words: set[str]
) -> set[str]:
    """TASK-1092 w4a D9 — the history-only terms ``before`` states only in statements citing nothing
    but the current encounter's lines, each of which the note still states in other words (e2e r19:
    v1's "The chest tightness has improved, but there was a brief episode when walking fast from the
    parking area [S55 E2]"; v2 still wrote "only a little when walking fast from the parking area").
    Such a word is the writer's wording of today's line; that an earlier encounter happens to say it
    too ("… with these episodes" [S11 E1]) does not make it an earlier record's, and asking the
    repair to "check it against the earlier records" (r19 v2's false "… stated from the earlier
    records: episode") is wrong. A statement survives when its today-grounded terms (one at least)
    are all still in the note; one that did not survive keeps every term it lost."""
    if current is None:
        return set()
    today: set[str] = set()
    other: set[str] = set()
    for statement in _statements(before):
        seqs = {
            int(m.group("seq"))
            for bracket in _BRACKET.findall(statement.body)
            for m in _CITED_ENCOUNTER.finditer(bracket)
        }
        terms = set(_terms(statement.body))
        grounded_today = {term for term in terms if ground.term(term) == "current"}
        if (
            seqs == {current}
            and not statement.dated
            and grounded_today
            and grounded_today <= note_words
        ):
            today |= terms
        else:
            other |= terms
    return today - other


def _survived_wording(
    before: str, note_words: set[str], note_numbers: set[NumberKey], ground: _Grounding
) -> set[str]:
    """TASK-1092 w6a D9 — the plain words ``before`` lost only from statements the note still
    states (e2e r20 v3: "… to the second floor of the office [S5 E1, S6 E1]" written again without
    "of the office"; "Fine, at a vastet in ten milligrams at night" — the doctor's acknowledgement —
    beside "Atorvastatin 10 milligrams at night"). The gap named "office" and "vastet", checking
    nothing. A statement survived when every value of it is still in the note and either it is an
    acknowledgement (it opens with an answer word) or it lost one word and keeps three in four of its
    terms and values. A word lost from any statement that did not survive stays a lost term ("… ;
    sugars are high" beside a kept "tightness … better" did not survive); a code (ECG, HbA1c) is
    never mere wording."""
    survived: set[str] = set()
    lost_whole: set[str] = set()
    for statement in _statements(before):
        # Only what the sources state counts: an ungrounded word is never a lost term either.
        terms = {stem: shown for stem, shown in _terms(statement.body).items() if ground.term(stem)}
        numbers = set(_numbers(_plain(statement.body)))
        gone = {stem for stem in terms if stem not in note_words}
        if not gone:
            continue
        plain_words = all(not _is_code(terms[stem]) for stem in gone)
        kept = len(set(terms) - gone) + len(numbers & note_numbers)
        acknowledgement = bool(_ANSWER_WORD.match(statement.body)) and bool(numbers)
        reworded = len(gone) == 1 and kept >= _SURVIVED_SHARE * (kept + len(gone))
        if plain_words and numbers <= note_numbers and (acknowledgement or reworded):
            survived |= gone
        else:
            lost_whole |= gone
    return survived - lost_whole


#: D9 — an acknowledgement's answer word ("Fine, …", "Yes, …").
_ANSWER_WORD = re.compile(
    r"^\s*(?:yes|yeah|okay|ok|fine|good|right|alright|sure)\b\s*[,!.:;]", re.I
)
#: D9 — the share of its terms and values a reworded statement keeps.
_SURVIVED_SHARE = 0.75


def _lost(
    before: str,
    ground: _Grounding,
    note_words: set[str],
    note_numbers: set[NumberKey],
    current: int | None = None,
    emptied: bool = False,
) -> tuple[dict[str, tuple[str, Tier]], list[tuple[NumberKey, Tier]]]:
    """The grounded terms and values ``before`` stated that are gone from the WHOLE note: a term
    still stated elsewhere was moved (the post-pass rehomes and dedupes), not lost. What ``before``
    states only beside a superseded dose is never lost (TASK-1079 r17), and a history-only term it
    states only in today's cited statements is today's wording, not a record's (TASK-1092 w4a D9).
    """
    stale_terms, stale_numbers = _stale_only(before, ground)
    # An emptied section lost its statements whatever words survive elsewhere.
    todays = set() if emptied else _todays_wording(before, current, ground, note_words)
    survived = set() if emptied else _survived_wording(before, note_words, note_numbers, ground)
    terms = {
        stem: (shown, tier)
        for stem, shown in _terms(before).items()
        if stem not in note_words
        and stem not in stale_terms
        and stem not in survived
        and (tier := ground.term(stem)) is not None
        and not (tier == "history" and stem in todays)
        and not (tier == "history" and stem in _GENERIC_RECORD_STEMS)
    }
    numbers = [
        (n, tier)
        for n in _numbers(_plain(before))
        if n not in note_numbers
        and n not in stale_numbers
        and (tier := ground.number(n)) is not None
    ]
    return terms, numbers


def _earlier_encounters_note(plan: NotePlanV1, previous: Mapping[str, str]) -> bool:
    """TASK-1092 w3b N10 — ``previous`` is an EARLIER encounter's note, not this encounter's previous
    version: it cites encounters, none of them this plan's current (later) one (e2e r18: encounter
    2's first note, guarded against encounter 1's)."""
    current = _current_encounter(plan)
    if current is None or current < 2:
        return False
    cited = {
        int(m.group("seq"))
        for text in previous.values()
        for bracket in _BRACKET.findall(text)
        for m in _CITED_ENCOUNTER.finditer(bracket)
    }
    return bool(cited) and max(cited) < current


def _is_current_plan(plan: NotePlanV1, key: str) -> bool:
    title = plan.heading_title(key)
    return bool(_PLAN_TITLE.search(title)) and not _NOT_CURRENT_PLAN_TITLE.search(title)


def _names(text: str, drug: str) -> bool:
    return re.search(rf"(?<![\w-]){re.escape(drug)}(?![\w-])", text) is not None


def _order_drugs(statement: _Statement, ground: _Grounding) -> list[str]:
    """TASK-1092 w3b N2 — the drugs ``statement`` orders with a dose that still holds: each named
    drug, the statement stating a grounded dose and no dose this visit replaced. The dose a change
    names as changed FROM ("increased from 500 mg to 1000 mg") is not the order's."""
    if ground.stale_doses(statement.body):
        return []
    plain = _without_changed_from(_plain(_affirmed(statement.body)))
    doses = [n for n in _numbers(plain) if n[1] in _DOSE_UNITS]
    if not doses or any(ground.number(n) is None for n in doses):
        return []
    text = _normalise(plain)
    return [drug for drug in sorted(ground.drugs) if _names(text, drug)]


def _lost_orders(before: str, now: str, ground: _Grounding) -> list[tuple[_Statement, list[str]]]:
    """The previous plan's order statements whose drug the plan no longer names, with those drugs.
    Another section naming the drug ("Current medications include …") does not keep the order."""
    text = _normalise(_plain(now))
    lost: list[tuple[_Statement, list[str]]] = []
    for statement in _statements(before):
        drugs = [drug for drug in _order_drugs(statement, ground) if not _names(text, drug)]
        if drugs:
            lost.append((statement, drugs))
    return lost


def _order_gap(plan: NotePlanV1, key: str, drugs: Sequence[str]) -> CoverageGap:
    title = plan.heading_title(key)
    named = ", ".join(drug.capitalize() for drug in drugs)
    return CoverageGap(
        kind="ungrounded",
        section_key=key,
        detail=(
            f"Removed from {title}: the medication orders {REGRESSION_PHRASE} stated "
            f"{ORDER_PHRASE}: {named}. Restore them from the consultation before signing."
        ),
    )


def _order_tiers(statement: _Statement, ground: _Grounding) -> list[Tier] | None:
    """:func:`_statement_tiers` for an order: the dose it changed FROM is not stated as current."""
    tiers: list[Tier] = []
    for stem in _terms(statement.body):
        if (tier := ground.term(stem)) is None:
            return None
        tiers.append(tier)
    for number in _numbers(_without_changed_from(_plain(statement.body))):
        if (tier := ground.number(number)) is None:
            return None
        tiers.append(tier)
    return tiers


def _without_false_claims(plan: NotePlanV1, previous: Mapping[str, str]) -> Mapping[str, str]:
    """TASK-1092 lane NOTE X2 — the previous version without a "no changes to the plan" this visit's
    own dose changes contradict: a correction that drops it loses nothing."""
    if not plan_changed_today(plan):
        return previous
    return {key: without_no_change_claims(text) for key, text in previous.items()}


def regression_gaps(
    plan: NotePlanV1,
    previous: Mapping[str, str],
    current: Mapping[str, str],
    keys: Sequence[str],
) -> list[CoverageGap]:
    """One gap per section of ``keys`` (template order) that lost grounded content the previous
    version stated. ``current`` is the WHOLE note (preserved sections included)."""
    if not previous or _earlier_encounters_note(plan, previous):
        return []
    ground = _grounding(plan)
    current_seq = _current_encounter(plan)
    note_words, note_numbers = _note_terms(current)
    wanted = set(keys) - preserved_keys(plan)
    gaps: list[CoverageGap] = []
    previous = _without_false_claims(plan, previous)
    for heading in plan.headings:
        key = heading.key
        before = previous.get(key)
        if key not in wanted or _unwritten(before):
            continue
        assert before is not None  # noqa: S101 — _unwritten(None) is True
        emptied = _unwritten(current.get(key, ""))
        terms, numbers = _lost(before, ground, note_words, note_numbers, current_seq, emptied)
        named, check_only = _named(terms, numbers)
        if named:
            gaps.append(_gap(plan, key, named, emptied=emptied, check_only=check_only))
        if _is_current_plan(plan, key):
            lost = _lost_orders(before, current.get(key, ""), ground)
            drugs = list(dict.fromkeys(drug for _, found in lost for drug in found))
            if drugs:
                gaps.append(_order_gap(plan, key, drugs))
        for regression in indication_regressions(plan, previous, current, [key]):
            gaps.append(_indication_gap(plan, regression))
        # An emptied section's gap already says it lost everything it stated.
        if not emptied and (advice := _lost_advice(plan, key, before, current)):
            gaps.append(_advice_gap(plan, key, advice))
    return gaps


# --- lost advice (TASK-1092 w6a R20-4) ----------------------------------------------------------

#: Sections that carry the visit's advice, counselling, instructions and the patient's adherence.
_ADVICE_TITLE = re.compile(
    r"\bplan\b|\beducation\b|\bcounsel|\bconsent\b|\badvice\b|\binstruction|\bfollow|"
    r"\badherence\b",
    re.IGNORECASE,
)
#: The labels a citation bracket names, each with its encounter ("S72 E2").
_CITED_LABEL = re.compile(r"(?<![\w-])(?P<label>[SA]\d+)(?:\s+E(?P<seq>\d+))?(?![\w-])")
#: Words too common to say whether a line's advice is still stated. A lexicon of the check.
_ADVICE_STOP = frozenset(
    {
        "please", "until", "then", "that", "this", "with", "from", "have", "your", "will", "some",
        "what", "when", "very", "just", "also", "about", "like", "they", "them", "there", "their",
        "been", "were", "more", "only", "into", "does", "should", "could", "would", "after",
        "before", "doctor", "okay", "yes",
    }
)  # fmt: skip
#: A line's advice is still stated when the note states this share of its words.
_ADVICE_STATED_SHARE = 2 / 3
#: How much of a lost statement a gap quotes.
_ADVICE_QUOTE_MAX = 240


def _cited_current_labels(body: str, current: int | None) -> list[str] | None:
    """The transcript labels ``body`` cites when every one of them is the current encounter's;
    ``None`` when it cites none, or any other."""
    labels: list[str] = []
    for bracket in _BRACKET.findall(body):
        for m in _CITED_LABEL.finditer(bracket):
            if current is None or m.group("seq") is None or int(m.group("seq")) != current:
                return None
            labels.append(m.group("label"))
    return labels or None


def _line_texts(plan: NotePlanV1) -> dict[str, str]:
    """Each transcript label → its line's words (lead label off)."""
    found: dict[str, str] = {}
    for block in plan.blocks:
        if block.role not in ("encounter_transcript", "attachment_transcript"):
            continue
        for row in block.content.splitlines():
            if m := re.match(r"^\s*\[(?P<label>[SA]\d+)[^\]]*\]\s*(?P<text>.*)$", row):
                found.setdefault(m.group("label"), m.group("text"))
    return found


def _line_stated(text: str, note_words: set[str]) -> bool:
    words = {
        _stem(token)
        for token in _TOKEN.findall(_plain(text))
        if len(token) >= 4 and token.lower() not in _ADVICE_STOP and token.lower() not in _FILLER
    }
    if not words:
        return True
    return sum(word in note_words for word in words) >= _ADVICE_STATED_SHARE * len(words)


def _lost_advice(
    plan: NotePlanV1, key: str, before: str, current: Mapping[str, str]
) -> list[_Statement]:
    """TASK-1092 w6a R20-4 — e2e r20, whole regenerate: v3 lost the advice the previous version
    stated ("use lift for now, and no rushing on the stairs until the stress test [S72 E2]"; in the
    live note also "He can go to work", the amlodipine side-effect counselling, the metformin GI
    advice, the aspirin tolerance) and the term diff named only "office" / "vastet": "lift" is a
    short word and "no rushing" a negation, neither a term. Read per statement instead: a statement of
    an advice / counselling / plan / follow-up / adherence section, citing only the current
    encounter's lines, is lost when no sentence of the note cites any of those lines and the note
    states less than two thirds of their words."""
    if not _ADVICE_TITLE.search(plan.heading_title(key)):
        return []
    current_seq = _current_encounter(plan)
    lines = _line_texts(plan)
    note_words = set().union(*(_words(text) for text in current.values())) if current else set()
    cited_now = {
        m.group("label")
        for text in current.values()
        for bracket in _BRACKET.findall(text)
        for m in _CITED_LABEL.finditer(bracket)
    }
    lost: list[_Statement] = []
    for statement in _statements(before):
        if statement.dated:
            continue
        labels = _cited_current_labels(statement.body, current_seq)
        if labels is None or any(label in cited_now for label in labels):
            continue
        said = " ".join(lines.get(label, "") for label in labels)
        if said.strip() and not _line_stated(said, note_words):
            lost.append(statement)
    return lost


def _advice_gap(plan: NotePlanV1, key: str, statements: Sequence[_Statement]) -> CoverageGap:
    title = plan.heading_title(key)
    quoted = "; ".join(f'"{statement.body[:_ADVICE_QUOTE_MAX]}"' for statement in statements)
    return CoverageGap(
        kind="ungrounded",
        section_key=key,
        detail=(
            f"Removed from {title}: the advice {REGRESSION_PHRASE} stated from the sources: "
            f"{quoted}. Restore it from the consultation before signing."
        ),
    )


def _indication_gap(plan: NotePlanV1, regression: IndicationRegression) -> CoverageGap:
    """TASK-1092 w4a D5 — a drug the regenerate gave another drug's indication (e2e r19: "Metformin
    increased to 1000mg twice daily for blood pressure control"). ``with a dose`` makes it a
    medication gap at the gateway (safety-critical)."""
    title = plan.heading_title(regression.key)
    return CoverageGap(
        kind="ungrounded",
        section_key=regression.key,
        detail=(
            f"{title} gives {regression.drug.capitalize()} (an order {ORDER_PHRASE}) the indication "
            f'"{regression.written}", which its sources do not state; {REGRESSION_PHRASE} stated '
            f'"{regression.previous}". Restore the drug\'s own indication before signing.'
        ),
    )


# --- the deterministic restore (TASK-1079 round 12) ---------------------------------------------

#: A statement's dated lead label: "Earlier record (2025-11-14): ", "Encounter 1 (2026-10-19 …): ".
_DATED_LABEL = re.compile(
    r"^\s*(?:earlier\s+record|encounter\s+\d+)\s*\([^)]*\d{4}[^)]*\)\s*:\s*", re.IGNORECASE
)
#: A sentence ends at a stop before any word — e2e r13: the model wrote "… rash [S5 E1]. the patient
#: is allergic …", and a stop before a lower-case word did not end the sentence — but never after a
#: title or a common abbreviation ("Dr. Rao", "e.g. ECG").
_SENTENCE_STOP = re.compile(
    r"(?<!\bDr\.)(?<!\bMr\.)(?<!\bMs\.)(?<!\bMrs\.)(?<!\bvs\.)(?<!\be\.g\.)(?<!\bi\.e\.)"
    r"(?<=[.!?])\s+(?=[A-Za-z\[])|\n+"
)
_STATEMENT_STOP = re.compile(r"\s*;\s+")
_TRAILING_CITATIONS = re.compile(r"(?:\s*\[[^\]]*\])+\s*\.?\s*$")


@dataclass(frozen=True)
class _Statement:
    """One statement of the previous version, as it would be written back."""

    text: str
    #: The statement without its dated label — what is checked against the sources.
    body: str
    dated: bool


def without_fact_ids(text: str) -> str:
    """``text`` without a ledger fact id or row prefix ("E1-F24 plan: ") outside its citations."""
    out: list[str] = []
    at = 0
    for m in _BRACKET.finditer(text):
        out.extend([_FACT_ID.sub("", text[at : m.start()]), m.group(0)])
        at = m.end()
    out.append(_FACT_ID.sub("", text[at:]))
    return "".join(out)


def _statements(section: str) -> list[_Statement]:
    """Each sentence's ``;``-separated statements. A statement inherits its sentence's dated label,
    and the sentence's closing citations when it carries none of its own. A ledger fact id copied
    into the prose is never part of one (TASK-1079 r17)."""
    found: list[_Statement] = []
    for sentence in _SENTENCE_STOP.split(without_fact_ids(section).strip()):
        sentence = sentence.strip()
        if not sentence:
            continue
        m = _DATED_LABEL.match(sentence)
        label = f"{m.group(0).strip()} " if m else ""
        parts: list[str] = []
        for part in _STATEMENT_STOP.split(sentence[m.end() :] if m else sentence):
            part = part.strip()
            if not part:
                continue
            # TASK-1079 r13 — a part that starts lower-case continues its clause ("Allergy to
            # penicillin; reaction: gives them a rash"): it is never a statement of its own.
            if parts and not part[0].isupper() and not part.startswith("["):
                parts[-1] = f"{parts[-1]}; {part}"
            else:
                parts.append(part)
        tail = _TRAILING_CITATIONS.search(parts[-1]) if parts else None
        cites = " ".join(_BRACKET.findall(tail.group(0))) if tail else ""
        for part in parts:
            body = part.rstrip(".").strip()
            if cites and not _BRACKET.search(body):
                body = f"{body} {cites}"
            body = body[:1].upper() + body[1:]  # TASK-1079 r13 — a sentence, capitalised
            found.append(_Statement(text=f"{label}{body}.", body=body, dated=m is not None))
    return found


def _statement_tiers(statement: _Statement, ground: _Grounding) -> list[Tier] | None:
    """The tier of every term and value the statement states; ``None`` when any one is ungrounded
    (draft-only, invented, negated in the sources) or a value a current line superseded."""
    # TASK-1079 r17 — a drug at a dose this visit replaced, whatever else states that number.
    if ground.stale_doses(statement.body):
        return None
    tiers: list[Tier] = []
    for stem in _terms(statement.body):
        if (tier := ground.term(stem)) is None:
            return None
        tiers.append(tier)
    for number in _numbers(_plain(statement.body)):
        if (tier := ground.number(number)) is None:
            return None
        tiers.append(tier)
    return tiers


def restore_lost_statements(
    plan: NotePlanV1,
    previous: Mapping[str, str],
    current: Mapping[str, str],
    keys: Sequence[str],
) -> dict[str, str]:
    """The sections of ``keys`` with the previous version's lost statements written back — run
    after the one repair, on what it still left out (e2e r12b: "Sugars are high", a dated clinic
    record). ``current`` is the WHOLE note; only changed sections are returned.

    A statement is written back, as the previous version wrote it (citations and dated label
    included) at the end of the same section, only when it carries a lost term or value (gone from
    the whole note) affirmed, every term and value it states is still grounded in the sources
    (never draft-only, never a superseded value), each citation names a label the inputs carry, and
    — when anything in it is grounded only in the history — it carries its dated label.
    """
    if not previous or _earlier_encounters_note(plan, previous):
        return {}
    ground = _grounding(plan)
    current_seq = _current_encounter(plan)
    note_words, note_numbers = _note_terms(current)
    wanted = set(keys) - preserved_keys(plan)
    restored: dict[str, str] = {}
    # TASK-1094 M2 — statements a demographics section held that belong to another section, by the
    # section of the note that cites their lines (written after the loop, in that section).
    elsewhere: dict[str, list[str]] = {}
    previous = _without_false_claims(plan, previous)
    for heading in plan.headings:
        key = heading.key
        before = previous.get(key)
        if key not in wanted or _unwritten(before):
            continue
        assert before is not None  # noqa: S101 — _unwritten(None) is True
        demographics = bool(_DEMOGRAPHICS_TITLE.search(heading.title))
        terms, numbers = _lost(
            before,
            ground,
            note_words,
            note_numbers,
            current_seq,
            _unwritten(current.get(key, "")),
        )
        lost_terms, lost_numbers = set(terms), {n for n, _ in numbers}
        all_lost = (frozenset(lost_terms), frozenset(lost_numbers))
        text = current.get(key, "")
        section_words = _words(text)
        section_numbers = set(_numbers(_plain(text)))
        added: list[str] = []
        if _is_current_plan(plan, key):
            # TASK-1092 w3b N2 — a lost order goes back first, whatever else the section states.
            added.extend(_restorable_orders(plan, before, text, ground))
        # TASK-1092 w6a R20-4 — today's lost advice goes back as the previous version wrote it.
        for statement in _lost_advice(plan, key, before, {**current, **restored}):
            if statement.text not in added and not strip_unknown_citations(plan, statement.text)[1]:
                added.append(statement.text)
        for back in added:
            section_words |= _words(back)
            section_numbers |= set(_numbers(_plain(back)))
            lost_terms -= set(_terms(back))
            lost_numbers -= set(_numbers(_plain(back)))
        for statement in _statements(before):
            if statement.text in added:
                continue
            affirmed = _affirmed(statement.body)
            stated_terms = set(_terms(affirmed))
            stated_numbers = set(_numbers(_plain(affirmed)))
            carries = stated_terms & lost_terms or stated_numbers & lost_numbers
            if not carries:
                continue
            # TASK-1079 r13 — a statement that also restates what the section already says is the
            # same fact in other words (e2e r13 v2: the allergy beside "Allergies: Penicillin"):
            # writing it back repeats it, so what it lost stays a gap for review instead.
            if (stated_terms - all_lost[0]) & section_words or (
                (stated_numbers - all_lost[1]) & section_numbers
            ):
                continue
            tiers = _statement_tiers(statement, ground)
            if tiers is None or ("history" in tiers and not statement.dated):
                continue
            if strip_unknown_citations(plan, statement.text)[1]:
                continue
            if demographics and not _IDENTITY_TEXT.search(statement.body):
                # TASK-1094 M2 — a clinical statement is never written back into a demographics
                # section: it goes to the section that cites its lines, or stays a gap for review.
                anchor = _anchor_section(plan, statement, {**current, **restored}, wanted)
                if anchor is None:
                    continue
                elsewhere.setdefault(anchor, []).append(statement.text)
            else:
                added.append(statement.text)
            lost_terms -= set(_terms(statement.body))
            lost_numbers -= set(_numbers(_plain(statement.body)))
            section_words |= _words(statement.body)
            section_numbers |= set(_numbers(_plain(statement.body)))
        if not added:
            continue
        back = " ".join(added)
        restored[key] = back if _unwritten(text) else f"{text.rstrip()} {back}"
        note_words |= _words(back)
        note_numbers |= set(_numbers(_plain(back)))
    for key, statements in elsewhere.items():
        text = restored.get(key, current.get(key, ""))
        fresh = [statement for statement in statements if statement not in text]
        if not fresh:
            continue
        back = " ".join(fresh)
        restored[key] = back if _unwritten(text) else f"{text.rstrip()} {back}"
    return restored


def _anchor_section(
    plan: NotePlanV1, statement: _Statement, current: Mapping[str, str], wanted: set[str]
) -> str | None:
    """TASK-1094 M2 — the section a statement a demographics section held belongs in: the written,
    regenerated section that cites most of its source lines (ties: the most words it shares with
    the statement), else none — a statement nothing anchors stays a gap for review."""
    labels = {
        m.group("label") for m in _CITED_LABEL.finditer(" ".join(_BRACKET.findall(statement.body)))
    }
    if not labels:
        return None
    words = set(_terms(_affirmed(statement.body)))
    best: tuple[int, int] = (0, 0)
    found: str | None = None
    for heading in plan.headings:
        key = heading.key
        text = current.get(key, "")
        if key not in wanted or _DEMOGRAPHICS_TITLE.search(heading.title) or _unwritten(text):
            continue
        cited = {m.group("label") for m in _CITED_LABEL.finditer(" ".join(_BRACKET.findall(text)))}
        score = (len(labels & cited), len(words & _words(text)))
        if score[0] > 0 and score > best:
            best, found = score, key
    return found


def _restorable_orders(plan: NotePlanV1, before: str, now: str, ground: _Grounding) -> list[str]:
    """The previous plan's lost order statements that can be written back as that version wrote
    them: every term and value grounded (an indication only the history words, "for blood pressure
    control", may stay when the order cites this encounter) and every citation one the inputs
    carry. A statement at a dose this visit replaced is never one (:func:`_order_drugs`)."""
    current = _current_encounter(plan)
    out: list[str] = []
    for statement, _drugs in _lost_orders(before, now, ground):
        tiers = _order_tiers(statement, ground)
        if tiers is None:
            continue
        cites_current = current is None or any(
            int(m.group("seq")) == current
            for bracket in _BRACKET.findall(statement.body)
            for m in _CITED_ENCOUNTER.finditer(bracket)
        )
        if "history" in tiers and not (statement.dated or cites_current):
            continue
        if strip_unknown_citations(plan, statement.text)[1]:
            continue
        out.append(statement.text)
    return out


async def regression_guard_enabled() -> bool:
    """The kill switch: OFF only when the platform value is exactly ``false``. Unset, malformed or
    unreadable leaves the guard ON (the descriptor default) — a missing switch never turns a safety
    check off."""
    try:
        value = await regen_sampling._platform_setting(REGRESSION_GUARD_KEY)
    except Exception:  # noqa: BLE001 — an unreadable control plane keeps the guard on
        return True
    return value is not False


def preserved_keys(plan: NotePlanV1) -> set[str]:
    """TASK-1094 R3-B — the sections the plan carries verbatim from the latest note version: a
    section regenerate's untouched headings, a full regenerate's clinician-edited ones. They are the
    clinician's (or the stored note's) text, never this run's, so they are never lost and never
    written back."""
    return set(plan.preserve.section_keys) if plan.preserve else set()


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
