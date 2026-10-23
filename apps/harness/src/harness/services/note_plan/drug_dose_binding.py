"""TASK-1094 R3-A — a drug bound to a dose no source binds to it (SAFETY). Pure; no model call.

The round-2 local e2e: the ASR heard the doctor's "starting aspirin 75 mg once daily" as "starting
as in 75mg once daily"; the regenerated note wrote "Starting Metformin as in 75mg once daily" — the
patient's own drug (named, with another dose, on another line) bound to the misheard dose — and it
was signed into the EMR with no flag. The coverage check that a dosed drug is NAMED by a source
passes it: metformin is named.

A dose a note states is BOUND to the drug nearest before it in its sentence (else the first drug
after it). The binding is supported when a source line binds the same value — "75 mg", "75mg" and
"seventy-five milligrams" read alike, a gram as a thousand milligrams, a spoken "metformin one
thousand twice" with no unit as the value — to the same drug (an alias the ledger joins counts).
A source is a transcript, a record (pre-summary, results) or the clinician's own edit: never the
model-built fact ledger and never the AI's draft, which can carry the same mis-binding.

A drug word is one a source states with a dose or a dosing number, one the ledger records as a
medication, or one the note itself states with a dose. Only a drug some source NAMES is checked: a
drug no source names at all is the coverage check's ("… with a dose, which no source names"). A dose
an ASR fragment introduces ("as in 75mg") is no medication statement, whatever drug it is bound to.
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, replace

from harness.services.note_plan.coverage import (
    _ANY_BRACKET,
    _MEDICATION_KINDS,
    _NOT_A_DRUG,
    _dosed_drugs,
    _normalise,
    _strip_lead_label,
    _substance_name,
)
from harness.services.note_plan.models import NotePlanV1

#: Blocks that are no source of a binding: the model-built ledger and the AI's own draft.
_NOT_A_SOURCE = frozenset({"encounter_ledger", "draft_ai"})
#: A number on normalised text, with a dose unit when one follows — never a lab unit ("mg/dl").
_NUMBER = re.compile(
    r"(?<![\w./])(?P<value>\d+(?:\.\d+)?)(?:\s*(?P<unit>mg|mcg|g|ml|iu|units?)(?![a-z0-9])"
    r"(?!\s*/\s*(?:d?l|ml|dl)\b))?(?![\d/])"
)
_WORD = re.compile(r"[a-z][a-z-]*")
#: A dosing number with no unit, as it is spoken: "metformin one thousand twice".
_DOSING_NUMBER = re.compile(
    r"(?<![\w-])(?P<drug>[a-z][a-z-]{3,})\s+\d+(?:\.\d+)?\s+"
    r"(?:twice|once|thrice|daily|bd|od|tds|qid|at night|in the morning|times)\b"
    # … or a dose a change or a schedule states: "metformin to 1 g", "aspirin at 75 mg".
    r"|(?<![\w-])(?P<changed>[a-z][a-z-]{3,})\s+(?:to|at|of)\s+\d+(?:\.\d+)?\s*"
    r"(?:mg|mcg|g|ml|iu|units?)(?![a-z0-9/])"
    # … or a brand with its letter: "t. clopilet a 75 mg".
    r"|(?<![\w-])(?P<brand>[a-z][a-z-]{3,})\s+[a-z]{1,2}\s+\d+(?:\.\d+)?\s*"
    r"(?:mg|mcg|g|ml|iu)(?![a-z0-9/])"
)
#: A sentence ends after ".", "!", "?" or ";" — never after a lone letter ("t. clopilet").
_SENTENCE = re.compile(r"(?<=[.!?;])(?<!\b[a-z]\.)\s+")
#: Milligrams per unit, where one unit is a scale of another.
_TO_MG = {"mg": 1.0, "g": 1000.0, "mcg": 0.001}
#: Where one drug's part of a sentence may end and the next one's begin.
PART_BREAK = re.compile(r"\s*;\s*|,\s+(?:and\s+)?|\s+and\s+", re.IGNORECASE)
#: An ASR fragment standing where a drug was said: "starting as in 75mg" (aspirin misheard). A dose
#: it introduces is no medication statement, whatever drug the sentence names.
_GARBLE = re.compile(r"\bas in\s+$")


@dataclass(frozen=True)
class Binding:
    drug: str | None
    value: str  # canonical digits
    unit: str | None
    at: int  # the number's start on the normalised text
    drug_at: int | None = None  # where its drug word starts
    garbled: bool = False  # introduced by an ASR fragment ("as in 75mg")


def _unit(raw: str | None) -> str | None:
    if raw is None:
        return None
    return "units" if raw.startswith("unit") else raw


def _same_dose(a: Binding, b: Binding) -> bool:
    """``a`` (the note's, with a unit) states ``b``'s value — ``b`` spoken without a unit counts."""
    if b.unit is None:
        return float(a.value) == float(b.value)
    if a.unit == b.unit:
        return float(a.value) == float(b.value)
    if a.unit in _TO_MG and b.unit in _TO_MG:
        return abs(float(a.value) * _TO_MG[a.unit] - float(b.value) * _TO_MG[b.unit]) < 1e-9
    return False


def bindings(text: str, drugs: Mapping[str, str], *, units_only: bool) -> list[Binding]:
    """Each number of normalised ``text`` (with a dose unit only, when ``units_only``) and the drug
    it is a dose of: the nearest drug word before it, else the first after it, canonicalised."""
    words = [(m.start(), drugs[m.group(0)]) for m in _WORD.finditer(text) if m.group(0) in drugs]
    out: list[Binding] = []
    for m in _NUMBER.finditer(text):
        unit = _unit(m.group("unit"))
        if units_only and unit is None:
            continue
        before = [word for word in words if word[0] < m.start()]
        after = [word for word in words if word[0] > m.end()]
        found = before[-1] if before else (after[0] if after else None)
        out.append(
            Binding(
                found[1] if found else None,
                m.group("value"),
                unit,
                m.start(),
                found[0] if found else None,
            )
        )
    return out


def _source_bindings(lines: Sequence[str], drugs: Mapping[str, str]) -> list[Binding]:
    return [
        binding
        for line in lines
        for sentence in _SENTENCE.split(line)
        for binding in bindings(sentence, drugs, units_only=False)
        if binding.drug is not None
    ]


@dataclass
class DoseSources:
    """The source lines, the drug vocabulary (word → canonical name) and every binding a source
    line states under it."""

    lines: list[str]
    drugs: dict[str, str]
    supported: list[Binding]
    #: The drugs a source line names at all, with a dose or without.
    named: frozenset[str] = frozenset()

    def is_supported(self, binding: Binding) -> bool:
        return any(
            source.drug == binding.drug and _same_dose(binding, source) for source in self.supported
        )

    def with_note(self, text: str) -> DoseSources:
        """The vocabulary with the drugs the note itself states with a dose — the source lines
        read again under it ("increase metformin to 1 gram" names no dose right after the drug)."""
        extra = {
            d: d
            for d in _dosed_drugs(_normalise(_ANY_BRACKET.sub(" ", text)))
            if d not in self.drugs and d not in _NOT_A_DRUG
        }
        if not extra:
            return self
        drugs = {**self.drugs, **extra}
        return _sources(self.lines, drugs)


def _aliases(plan: NotePlanV1) -> dict[str, str]:
    """Every medication name the ledger records, each read as its fact's own (first) name."""
    out: dict[str, str] = {}
    for fact in plan.coverage.critical_facts or ():
        if fact.kind not in _MEDICATION_KINDS:
            continue
        found = [
            _substance_name(fact.key, " ".join(fact.anchors), False),
            *(_substance_name(anchor, anchor, False) for anchor in fact.anchors),
        ]
        names = [name for name in found if name and name not in _NOT_A_DRUG]
        if not names:
            continue
        canonical = next((out[name] for name in names if name in out), names[0])
        for name in names:
            out.setdefault(name, canonical)
    return out


def _source_lines(plan: NotePlanV1) -> Iterable[str]:
    for block in plan.blocks:
        if block.role in _NOT_A_SOURCE:
            continue
        for line in block.content.splitlines():
            text = _normalise(_ANY_BRACKET.sub(" ", _strip_lead_label(line)))
            if text.strip():
                yield text


def dose_sources(plan: NotePlanV1) -> DoseSources:
    lines = list(_source_lines(plan))
    drugs = _aliases(plan)
    for line in lines:
        named = [*_dosed_drugs(line)]
        for m in _DOSING_NUMBER.finditer(line):
            named.append(m.group("drug") or m.group("changed") or m.group("brand"))
        for drug in named:
            if drug not in _NOT_A_DRUG:
                drugs.setdefault(drug, drug)
    return _sources(lines, drugs)


def _sources(lines: list[str], drugs: dict[str, str]) -> DoseSources:
    named = frozenset(
        drugs[word] for line in lines for word in _WORD.findall(line) if word in drugs
    )
    return DoseSources(lines, drugs, _source_bindings(lines, drugs), named)


def describe(binding: Binding) -> str:
    """The gap's reason. "with a dose" makes the gateway read it as a medication gap: a
    safety-critical one the clinician must clear before signing."""
    dose = f"{binding.value} {binding.unit}" if binding.unit else binding.value
    if binding.garbled:
        return (
            f"it states {binding.drug or 'a medication'} with a dose ({dose}) read off a garbled "
            f'fragment of the recording ("as in {dose}") — check the medication against the '
            "recording"
        )
    return (
        f"it states {binding.drug} with a dose ({dose}) that no source line states for "
        f"{binding.drug} — check the medication against the recording"
    )


def split_parts(text: str) -> tuple[list[str], list[str]]:
    """``text`` cut where one drug's part may end: the parts and the separators between them."""
    parts: list[str] = []
    separators: list[str] = []
    at = 0
    for m in PART_BREAK.finditer(text):
        parts.append(text[at : m.start()])
        separators.append(m.group(0))
        at = m.end()
    parts.append(text[at:])
    return parts, separators


#: Words that open a subordinate clause: what follows depends on a main clause that is not there once
#: the rail has removed it ("…, as it is safe with Metformin and Atorvastatin").
_SUBORDINATORS = frozenset(
    "as which that because while whilst whereas although though since when whenever where if "
    "unless until who whom whose".split()
)
#: After "as" / "that" these words make a main clause or a fixed phrase, not a dependent one.
_NOT_SUBORDINATE_AFTER = {
    "as": frozenset(
        "per needed required advised instructed discussed planned noted directed above before "
        "usual well".split()
    ),
    "that": frozenset(
        "was is will has had would can should does did means may might could".split()
    ),
}
_LEAD_MARKER = re.compile(r"^[\s\-*•–—]+")


def _opens_subordinate(text: str) -> bool:
    """``text`` opens with a subordinating word that makes it depend on a main clause."""
    words = _WORD.findall(_normalise(_ANY_BRACKET.sub(" ", text)))
    if not words or words[0] not in _SUBORDINATORS:
        return False
    return len(words) < 2 or words[1] not in _NOT_SUBORDINATE_AFTER.get(words[0], frozenset())


def is_fragment(sentence: str) -> bool:
    """TASK-1096 D3 — ``sentence`` is no sentence: a subordinate opener (as / which / that /
    because / while …) with no main clause of its own, or less than two words. Run on what is left
    of a sentence after the rail removed a clause, so no fragment-only sentence is written."""
    bare = _LEAD_MARKER.sub("", _ANY_BRACKET.sub(" ", sentence)).strip()
    if bare.endswith("?"):
        return False
    bare = bare.strip(" .,;:!")
    words = _WORD.findall(_normalise(bare))
    if len(words) < 2:
        return True
    if not _opens_subordinate(bare):
        return False
    # "As the pain resolves, the patient was advised to rest": a main clause follows the comma.
    _, comma, tail = bare.partition(",")
    return not (comma and len(_WORD.findall(_normalise(tail))) >= 3)


def _dependent_span(parts: Sequence[str], separators: Sequence[str], drop: set[int]) -> set[int]:
    """The parts that depend on a removed one: a part right after it that opens a subordinate clause,
    and the parts that continue that clause up to the next ";" ("…, which the clinician confirmed is
    safe with Metformin and Atorvastatin; ECG was ordered": the ECG clause stays)."""
    extra: set[int] = set()
    for index in sorted(drop):
        at = index + 1
        if at >= len(parts) or at in drop or at in extra or not _opens_subordinate(parts[at]):
            continue
        extra.add(at)
        while at + 1 < len(parts) and ";" not in separators[at]:
            at += 1
            extra.add(at)
    return extra


def kept_parts(
    parts: Sequence[str], sources: DoseSources, separators: Sequence[str] = ()
) -> tuple[list[int], list[Binding]]:
    """The indexes of the parts to keep, and the unsupported bindings found. Doses are bound over
    the whole sentence (a part's dose may be the drug's of an earlier part: "metformin 500 mg in
    the morning and 1000 mg at night"); a part with a bad dose goes, with the dose-less parts
    between it and its drug ("Starting Metformin, as in 75mg"), and with the subordinate clause
    that depended on it ("…, as it is safe with Metformin and Atorvastatin": ``separators`` are the
    breaks between the parts, as :func:`split_parts` returns them)."""
    norm = [_normalise(_ANY_BRACKET.sub(" ", part)) for part in parts]
    starts: list[int] = []
    at = 0
    for text in norm:
        starts.append(at)
        at += len(text) + 1
    joined = " ".join(norm)

    def _part(offset: int) -> int:
        return max(i for i, start in enumerate(starts) if start <= offset)

    found = bindings(joined, sources.drugs, units_only=True)
    dosed = sorted({_part(binding.at) for binding in found})
    bad: list[Binding] = []
    drop: set[int] = set()
    for binding in found:
        index = _part(binding.at)
        earlier = [d for d in dosed if d < index]
        first = earlier[-1] + 1 if earlier else 0
        garbled = bool(_GARBLE.search(joined[: binding.at]))
        if not garbled and (
            binding.drug is None
            or binding.drug not in sources.named
            or sources.is_supported(binding)
        ):
            # A drug no source names at all is the coverage check's ("which no source names").
            continue
        bad.append(replace(binding, garbled=garbled))
        if binding.drug_at is not None:
            first = max(first, min(_part(binding.drug_at), index))
        drop.update(range(first, index + 1))
    if separators and len(separators) == len(parts) - 1:
        drop |= _dependent_span(parts, separators, drop)
    return [i for i in range(len(parts)) if i not in drop], bad
