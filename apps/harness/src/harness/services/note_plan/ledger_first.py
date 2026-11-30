"""TASK-1095 Exp B — ledger-first composition (EXPERIMENT ONLY; off unless the caller asks).

``execute_plan(..., ledger_first=True)`` runs :func:`apply_ledger_first` on the stored note: the
current encounter's medications, pertinent negatives and allergies are written from the FACT LEDGER
the plan carries (``coverage.criticalFacts`` + the ``encounter_ledger`` block rows), not from the
model's free text. The model still writes every narrative section; what changes is:

* **Medications** (``medication`` / ``dose_change`` facts) — one line per drug, with the status the
  fact states ("Started X", "Continues X", "X increased from A to B", "X stopped"; a fact stating
  no status is listed with none, and a model status for it is removed), the dose + unit
  from the fact's numbers, the frequency from its statement, and its citations. Written in the
  section the Document template files the kind under (a started / changed / stopped drug in the
  plan heading, a continued drug in the medication / treatment heading — the coverage checker's
  ``_KIND_HEADINGS``); every other sentence of that section naming the drug is replaced, and a
  sentence elsewhere naming it with another status or a dose no fact states is removed.
* **Allergies** (``allergy`` facts) — "Allergies: Allergic to X (reaction)" opens the allergy
  heading; any other model allergy sentence ("No known drug allergies") is removed. An "allergy"
  fact that is a negation naming no allergen ("No stomach upset") is a denial, and an allergen the
  statement does not name is left to the model's text.
* **Denials** (``negation`` facts) — "Denies X and Y" in the complaint heading (``_DENIAL_HOMES``);
  a sentence stating the denied thing un-negated while citing the denial's line ("Palpitations were
  noted [S4 E1]") is removed.

Headings are never added, renamed or reordered (Document templates are frozen); only sections this
run wrote are touched, never a preserved (clinician) section or an earlier-record sentence. With no
ledger (``criticalFacts`` absent) the note is left as written and a ``ledger_unavailable`` gap says
the experiment fell back.
"""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any

from harness.services.note_plan.coverage import _KIND_HEADINGS, _source_texts
from harness.services.note_plan.models import CoverageGap, CriticalFact, NotePlanV1
from harness.services.note_plan.postpass import (
    _DENIAL_HOMES,
    _EARLIER_LEAD,
    _PAST_TITLE,
    _PLACEHOLDER_TEXT,
    _dose_changes,
    _insert,
    _render,
    _Sentence,
    _sentences,
    _stored_run,
)

LEDGER_FIRST_UNAVAILABLE_DETAIL = (
    "Ledger-first composition (experiment) was not applied: this consultation has no fact ledger, "
    "so medications, denials and allergies are the model's own text."
)

#: One ledger row of an ``encounter_ledger`` block: ``E1-F9 dose_change: … [S5, S6]``.
_ROW = re.compile(
    r"^\s*(?P<id>E(?P<seq>\d+)-F(?P<n>\d+))\s+(?P<kind>[a-z_]+):\s*(?P<statement>[^\[]*?)\s*"
    r"\[(?P<cites>[^\]]*)\](?P<rest>.*)$"
)
_DOSE = re.compile(r"(?P<value>\d+(?:\.\d+)?)\s*(?P<unit>mg|mcg|µg|g|ml|iu|units?)\b", re.I)
_FROM_TO = re.compile(
    r"\bfrom\s+(?P<a>\d+(?:\.\d+)?)\s*(?P<au>mg|mcg|µg|g|ml|iu|units?)?\s+to\s+"
    r"(?P<b>\d+(?:\.\d+)?)\s*(?P<bu>mg|mcg|µg|g|ml|iu|units?)?",
    re.I,
)
_FREQUENCY = re.compile(
    r"\b(?:once|twice|thrice|three times|four times)\s+(?:a\s+day|daily|weekly)\b|"
    r"\b(?:at (?:night|bedtime)|in the (?:morning|evening)|every (?:morning|night|evening))\b|"
    r"\b(?:od|bd|bid|tds|tid|qid|hs|daily|weekly)\b",
    re.I,
)
#: Status words, most specific first. "changed" is any dose change with no direction.
_STATUS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("stopped", re.compile(r"\b(?:stop(?:ped|ping|s)?|discontinu\w*|withdr[ae]w\w*|hold|held|omit\w*)\b", re.I)),
    ("decreased", re.compile(r"\b(?:decreas\w*|reduc\w*|lower(?:ed|ing)?|taper\w*)\b", re.I)),
    ("increased", re.compile(r"\b(?:increas\w*|rais(?:e|ed|ing)|up-?titrat\w*|higher)\b", re.I)),
    ("changed", re.compile(r"\b(?:chang\w*|switch\w*|adjust\w*)\b", re.I)),
    ("started", re.compile(r"\b(?:start\w*|begin|began|begun|commenc\w*|initiat\w*|add(?:ed|ing)?|newly)\b", re.I)),
    ("continued", re.compile(r"\b(?:continu\w*|unchanged|same dose|no change)\b", re.I)),
)  # fmt: skip
_CHANGES = frozenset({"increased", "decreased", "changed"})
_NEGATED = re.compile(
    r"\b(?:no|not|denies|denied|deny|without|negative|absent|nil|none|never)\b", re.I
)
_NEGATION_LEAD = re.compile(
    r"^\s*(?:the\s+)?(?:patient\s+|pt\s+)?(?:denies|denied|reports no|no|not|without|"
    r"negative for|never had|nil)\s+(?:any\s+)?",
    re.I,
)
_ITEM_SPLIT = re.compile(
    r"\s*,\s*(?:and\s+)?(?:no\s+|any\s+)?|\s+(?:or|and|nor)\s+(?:no\s+|any\s+)?"
)
_ALLERGY_WORD = re.compile(r"\ballerg\w*|\bnkda\b|\bnka\b", re.I)
_REACTION = re.compile(
    r"\b(?:causes?|caused|gets?|got|develops?|developed|gives?(?:\s+me)?|leads? to|with|"
    r"reaction\s*:?)\s+(?:an?\s+|the\s+)?(?P<r>[a-z][a-z -]{1,40}?)\s*(?:[.,;)]|$)",
    re.I,
)
_KEY_FILLER = frozenset(
    {"instruction", "instructions", "dose", "dosage", "tablet", "tablets", "medication", "medicine",
     "drug", "allergy", "allergies", "allergic", "reaction", "known", "intolerance"}
)  # fmt: skip
_INTERVAL_TITLE = re.compile(r"\binterval\b", re.I)


@dataclass(frozen=True)
class _Fact:
    fact_id: str
    seq: int
    order: int
    kind: str
    key: str
    statement: str
    citations: tuple[str, ...]
    numbers: tuple[tuple[str, str | None], ...]


@dataclass
class LedgerFirstResult:
    sections: dict[str, str]
    gaps: list[CoverageGap] = field(default_factory=list)
    rendered_fact_ids: list[str] = field(default_factory=list)
    removed_sentences: int = 0
    #: Whether the plan carried any current-encounter ``negation`` fact to render denials from.
    denials_available: bool = False

    def report(self) -> dict[str, Any]:
        return {
            "applied": not self.gaps,
            "renderedFactIds": list(self.rendered_fact_ids),
            "removedSentences": self.removed_sentences,
            "denialsAvailable": self.denials_available,
        }


# --- The ledger the plan carries ----------------------------------------------------------------


def _ledger_facts(plan: NotePlanV1) -> list[_Fact]:
    """Every active ledger fact the plan carries: the block rows (statement, kind) joined with the
    critical facts (key, numbers, citations). A superseded row is not current."""
    critical: dict[str, CriticalFact] = {f.fact_id: f for f in plan.coverage.critical_facts or []}
    out: dict[str, _Fact] = {}
    for block in plan.blocks:
        if block.role != "encounter_ledger":
            continue
        for row in block.content.splitlines():
            m = _ROW.match(row)
            if m is None or "superseded by" in m.group("rest") or m.group("id") in out:
                continue
            crit = critical.get(m.group("id"))
            cites = [c.strip().split()[0] for c in m.group("cites").split(",") if c.strip()]
            out[m.group("id")] = _Fact(
                fact_id=m.group("id"),
                seq=int(m.group("seq")),
                order=int(m.group("n")),
                kind=m.group("kind"),
                key=crit.key if crit else f"{m.group('kind')}:",
                statement=m.group("statement").strip(),
                citations=tuple(crit.citations if crit and crit.citations else cites),
                numbers=tuple((n.value, n.unit) for n in crit.numbers) if crit else (),
            )
    for crit in critical.values():
        if crit.fact_id not in out:
            out[crit.fact_id] = _Fact(
                fact_id=crit.fact_id,
                seq=crit.encounter_seq,
                order=int(crit.fact_id.rsplit("F", 1)[-1] or 0),
                kind=crit.kind,
                key=crit.key,
                statement=" ".join(crit.anchors),
                citations=tuple(crit.citations),
                numbers=tuple((n.value, n.unit) for n in crit.numbers),
            )
    return sorted(out.values(), key=lambda f: (f.seq, f.order))


def _current_seq(plan: NotePlanV1, facts: Sequence[_Fact]) -> int | None:
    seqs = [e.seq for e in plan.sources.encounters] or [f.seq for f in facts]
    return max(seqs) if seqs else None


def _key_words(key: str) -> list[str]:
    tail = key.split(":", 1)[1] if ":" in key else key
    return [w for w in re.split(r"[^a-z0-9]+", tail.lower()) if w and w not in _KEY_FILLER]


def _status(text: str) -> str | None:
    return next((name for name, pattern in _STATUS if pattern.search(text)), None)


def _num(value: str) -> str:
    try:
        number = float(value)
    except ValueError:
        return value
    return str(int(number)) if number.is_integer() else str(number)


def _dose(value: str, unit: str | None) -> str:
    return f"{_num(value)} {unit.lower()}" if unit else _num(value)


# --- Section helpers ----------------------------------------------------------------------------


def _home(plan: NotePlanV1, keys: Sequence[str], words: Sequence[str]) -> str | None:
    """The written, current-visit heading a kind is filed under (a heading opening with the word
    before one only naming it), the coverage checker's rule."""
    titles = [
        (key, plan.heading_title(key).lower())
        for key in keys
        if not _PAST_TITLE.search(plan.heading_title(key))
        and not _INTERVAL_TITLE.search(plan.heading_title(key))
    ]
    for word in words:
        for key, title in titles:
            if title.startswith(word):
                return key
        pattern = re.compile(rf"\b{re.escape(word)}")
        for key, title in titles:
            if pattern.search(title):
                return key
    return None


def _denial_home(plan: NotePlanV1, keys: Sequence[str]) -> str | None:
    for pattern in _DENIAL_HOMES:
        for key in keys:
            title = plan.heading_title(key)
            if re.search(pattern, title, re.I) and not _PAST_TITLE.search(title):
                return key
    return None


def _drop(text: str, doomed: Any) -> tuple[str, int]:
    """``text`` without the sentences ``doomed(sentence_text)`` names (never one of an
    earlier-record line); a line left empty is not written."""
    sentences = _sentences(text)
    record_lines = {s.line for s in sentences if _EARLIER_LEAD.match(s.text)}
    kept: list[_Sentence] = []
    emptied: set[int] = set()
    for sentence in sentences:
        if sentence.line not in record_lines and doomed(sentence.text):
            emptied.add(sentence.line)
            continue
        kept.append(sentence)
    removed = len(sentences) - len(kept)
    if not removed:
        return text, 0
    return _render(kept, len(text.split("\n")), emptied), removed


def _names(text: str, words: Sequence[str]) -> bool:
    return bool(words) and all(re.search(rf"\b{re.escape(w)}", text, re.I) for w in words)


# --- Medications --------------------------------------------------------------------------------


@dataclass(frozen=True)
class _Medication:
    fact: _Fact
    drug: str
    status: str | None
    line: str
    allowed: frozenset[str]


def _medication(
    fact: _Fact, texts: Mapping[str, list[str]], changes: Mapping[str, Any]
) -> _Medication | None:
    words = _key_words(fact.key)
    drug = words[0] if words else None
    if drug is None:
        return None
    statement = fact.statement
    # No status word in the fact: none is invented — a dose change still changed, a plain
    # medication statement is listed with no status.
    status = _status(statement) or ("changed" if fact.kind == "dose_change" else None)
    stated = [(m.group("value"), m.group("unit").lower()) for m in _DOSE.finditer(statement)]
    numbered = [(v, u.lower()) for v, u in fact.numbers if u]
    old: str | None = None
    new: str | None = None
    if (m := _FROM_TO.search(statement)) is not None:
        unit = m.group("bu") or m.group("au")
        old = _dose(m.group("a"), m.group("au") or unit)
        new = _dose(m.group("b"), unit)
    if numbered:
        new = _dose(*numbered[-1])
    elif new is None and stated:
        new = _dose(*stated[-1])
    if status in _CHANGES and old is None and (change := changes.get(drug)) is not None:
        old = _dose(*change.earlier)
    frequency = f.group(0).lower() if (f := _FREQUENCY.search(statement)) else ""
    run = _stored_run(fact.citations, texts)
    Drug = drug.capitalize()
    tail = " ".join(part for part in (new or "", frequency) if part)
    if status == "started":
        body = f"Started {drug} {tail}"
    elif status == "continued":
        body = f"Continues {drug} {tail}"
    elif status is None:
        body = f"{Drug} {tail}"
    elif status == "stopped":
        body = f"{Drug} stopped"
    elif new:
        verb = "changed" if status == "changed" else status
        frm = f" from {old}" if old and old != new else ""
        body = f"{Drug} {verb}{frm} to {tail}"
    else:
        body = f"{Drug} dose {status}"
    line = f"{body.rstrip()} {run}".rstrip() + "."
    allowed = {_num(v) for v, _ in fact.numbers} | {_num(v) for v, _ in stated}
    if old:
        allowed.add(old.split()[0])
    return _Medication(fact, drug, status, line, frozenset(allowed))


def _conflicts(sentence: str, med: _Medication) -> bool:
    """A sentence naming the drug with another status, or with a dose no fact of it states."""
    said = _status(sentence)
    if said is not None and said != med.status:
        if not (said in _CHANGES and med.status in _CHANGES):
            return True
    return any(_num(m.group("value")) not in med.allowed for m in _DOSE.finditer(sentence))


def _render_medications(
    plan: NotePlanV1,
    out: dict[str, str],
    keys: Sequence[str],
    facts: Sequence[_Fact],
    texts: Mapping[str, list[str]],
    result: LedgerFirstResult,
) -> None:
    changes = _dose_changes(plan, texts)
    by_drug: dict[str, _Medication] = {}
    for fact in facts:
        if fact.kind not in ("medication", "dose_change"):
            continue
        med = _medication(fact, texts, changes)
        if med is None:
            continue
        held = by_drug.get(med.drug)
        # One line per drug: a dose change wins over a plain statement; else the later fact.
        if held is None or (med.fact.kind == "dose_change") >= (held.fact.kind == "dose_change"):
            by_drug[med.drug] = med
    placed: list[tuple[str, _Medication]] = []
    for med in by_drug.values():
        listed = med.status in (None, "continued")
        words = _KIND_HEADINGS["medication" if listed else "dose_change"]
        home = _home(plan, keys, words)
        if home is not None:
            placed.append((home, med))
    for key in keys:
        if _PAST_TITLE.search(plan.heading_title(key)):
            continue
        mine = [med for home, med in placed if home == key]
        others = [med for home, med in placed if home != key]

        def doomed(
            sentence: str, mine: list[_Medication] = mine, others: list[_Medication] = others
        ) -> bool:
            if any(_names(sentence, [m.drug]) for m in mine):
                return True
            return any(_names(sentence, [m.drug]) and _conflicts(sentence, m) for m in others)

        out[key], removed = _drop(out[key], doomed)
        result.removed_sentences += removed
    for home, med in placed:
        out[home] = _insert(out[home], med.line)
        result.rendered_fact_ids.append(med.fact.fact_id)


# --- Allergies and denials ----------------------------------------------------------------------


def _denied_items(statement: str) -> list[str]:
    lead = _NEGATION_LEAD.match(statement)
    if lead is None:
        return []
    rest = statement[lead.end() :].strip().rstrip(".").strip()
    items = [i.strip(" .") for i in _ITEM_SPLIT.split(rest)]
    return [i for i in items if i and re.search(r"[a-z]", i, re.I)]


def _join(items: Sequence[str]) -> str:
    return items[0] if len(items) == 1 else f"{', '.join(items[:-1])} and {items[-1]}"


def _render_allergies(
    plan: NotePlanV1,
    out: dict[str, str],
    keys: Sequence[str],
    facts: Sequence[_Fact],
    texts: Mapping[str, list[str]],
    result: LedgerFirstResult,
    denials: list[_Fact],
) -> None:
    parts: list[str] = []
    ids: list[str] = []
    none_known: _Fact | None = None
    for fact in facts:
        if fact.kind != "allergy":
            continue
        if _NEGATION_LEAD.match(fact.statement):
            if _ALLERGY_WORD.search(fact.statement):
                none_known = fact
            else:
                denials.append(fact)  # "No stomach upset" is a denial, never an allergy
            continue
        allergen = " ".join(_key_words(fact.key))
        cited = " ".join(line for label in fact.citations for line in texts.get(label, ()))
        if not allergen or not re.search(
            rf"\b{re.escape(allergen)}", f"{fact.statement} {cited}", re.I
        ):
            continue  # an allergen the sources do not name is left to the model's text
        reaction = _REACTION.search(fact.statement)
        react = f" ({reaction.group('r').strip()})" if reaction else ""
        parts.append(
            f"Allergic to {allergen}{react} {_stored_run(fact.citations, texts)}".rstrip() + "."
        )
        ids.append(fact.fact_id)
    if not parts and none_known is not None:
        parts.append(
            f"No known allergies {_stored_run(none_known.citations, texts)}".rstrip() + "."
        )
        ids.append(none_known.fact_id)
    if not parts:
        return
    home = _home(plan, keys, _KIND_HEADINGS["allergy"])
    if home is None:
        return
    for key in keys:
        if _PAST_TITLE.search(plan.heading_title(key)):
            continue
        out[key], removed = _drop(out[key], lambda s: bool(_ALLERGY_WORD.search(s)))
        result.removed_sentences += removed
    line = f"Allergies: {' '.join(parts)}"
    body = out[home]
    out[home] = line if not body.strip() or _PLACEHOLDER_TEXT.match(body) else f"{line}\n{body}"
    result.rendered_fact_ids.extend(ids)


def _render_denials(
    plan: NotePlanV1,
    out: dict[str, str],
    keys: Sequence[str],
    denials: Sequence[_Fact],
    texts: Mapping[str, list[str]],
    result: LedgerFirstResult,
) -> None:
    home = _denial_home(plan, keys)
    rendered: list[tuple[_Fact, list[str]]] = [
        (fact, items) for fact in denials if (items := _denied_items(fact.statement))
    ]
    if home is None or not rendered:
        return
    for key in keys:
        if _PAST_TITLE.search(plan.heading_title(key)):
            continue

        def doomed(sentence: str, key: str = key) -> bool:
            for fact, items in rendered:
                cites = any(re.search(rf"\b{re.escape(c)}\b", sentence) for c in fact.citations)
                for item in items:
                    words = [w for w in re.split(r"[^a-z0-9]+", item.lower()) if len(w) > 2]
                    if not _names(sentence, words):
                        continue
                    negated = bool(_NEGATED.search(sentence))
                    if (not negated and cites) or (negated and key == home):
                        return True
            return False

        out[key], removed = _drop(out[key], doomed)
        result.removed_sentences += removed
    for fact, items in rendered:
        line = f"Denies {_join(items)} {_stored_run(fact.citations, texts)}".rstrip() + "."
        out[home] = _insert(out[home], line)
        result.rendered_fact_ids.append(fact.fact_id)


# --- Entry point --------------------------------------------------------------------------------


def apply_ledger_first(
    plan: NotePlanV1, sections: Mapping[str, str], keys: Sequence[str]
) -> LedgerFirstResult:
    """The note with the current encounter's medications, denials and allergies written from the
    fact ledger, in the sections ``keys`` (the ones this run wrote) only."""
    out = dict(sections)
    if plan.coverage.critical_facts is None:
        gap = CoverageGap(kind="ledger_unavailable", detail=LEDGER_FIRST_UNAVAILABLE_DETAIL)
        return LedgerFirstResult(sections=out, gaps=[gap])
    written = [key for key in keys if key in out]
    facts = _ledger_facts(plan)
    current = _current_seq(plan, facts)
    facts = [f for f in facts if current is None or f.seq == current]
    texts, _ = _source_texts(plan)
    result = LedgerFirstResult(sections=out)
    denials = [f for f in facts if f.kind == "negation"]
    result.denials_available = bool(denials)
    _render_medications(plan, out, written, facts, texts, result)
    _render_allergies(plan, out, written, facts, texts, result, denials)
    _render_denials(plan, out, written, denials, texts, result)
    return result
