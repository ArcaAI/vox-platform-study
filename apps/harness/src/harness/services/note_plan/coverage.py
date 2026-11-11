"""Deterministic note coverage — the check the harness runs BEFORE the note is persisted.

Four checks, no model call:

* every active critical fact of the ledger is present in the note (one of its anchors, and each
  value with its unit);
* every number+unit a checked section states matches a source that section cites, and every blood
  pressure it states is one some input states (:func:`_pressure_gaps`);
* every citation label in ``sources[].refs`` resolves through ``coverage.sourceIds`` (or names a
  fact line of a ledger block the plan rendered);
* every safety statement a checked section makes is grounded (``ungrounded`` gaps): an allergy's
  agent and a dosed drug are stated by the source the sentence cites (any input when it cites
  none), a blood pressure or pulse a clause cites a source for is stated by that source, and a
  blood pressure or pulse is the one the visit's transcript states (the most recent
  encounter that states it) unless the note dates it — and an earlier one is never stated in its
  place; and a drug is never stated with an earlier dose as if it were the current one
  (:func:`_stale_dose_gaps`).

A citation is matched by its LABEL whatever its spelling: ``S8``, ``[S8]``, and the rendered
``[S8 E2]`` / ``[S8 E2 Doctor 00:00]`` all name ``S8``; ``[S9, S34]`` and
``[E1-F4 dose_change, E1-F5 medication]`` name every label in them. Citing a ledger fact cites the
sources that fact cites. In a sentence citing several sources, an allergen or a dosed drug is
checked against the citation that follows it. A label the section's text cites that no input
carries is unresolved even when ``sources[].refs`` omits it, and the executor strips it from the
stored note (:func:`strip_unknown_citations`). A citation that names an input block
(``[pre_summary]``, ``[Previous visits]``, ``[Today]``) cites that block's text; a bracketed name
no input carries is invented, supports nothing, and is stripped the same way.

A medication or allergy statement a later statement of the same drug or allergen replaces
(:func:`superseded_facts`, the gateway's Today-block rule) is not required; a note stating only
the replaced one has the current one missing, and the gap says so. A missing fact is filed under
the heading its kind belongs in, never merely the first one.

An anchor is the fact's key term or one of its aliases — alternatives, so one present is enough.
A multi-word term the note words differently is present when one of its distinctive words that
the cited source also states is in the note ("troponin" for "troponin blood test"); a one-word
term (a drug, an allergen) still has to be named. A follow-up is also present under the words a
note uses for one ("follow-up", "review") — its interval, when the ledger recorded one, is still
checked as a number.
When none of a fact's anchors occurs in the source lines the fact cites (the ledger described the
fact instead of quoting it: "metformin dosage change"), the check reads the SOURCE instead: the
anchor words the source does contain, every number the source states, and — when no anchor word
is in the source at all — a citation of that source in the note. A fact the note omits still
fails, because the source's own words and numbers are then missing.

No ledger (``coverage.criticalFacts`` absent) means the note was not checked: ``unchecked``.
The repair ONE call is the executor's; this module says which sections need it and what to tell it.
"""

from __future__ import annotations

import re
from collections.abc import Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass
from typing import Literal

from harness.services.note_plan.medication_status_guard import stopped_drug_gaps
from harness.services.note_plan.models import (
    CoverageCitationCounts,
    CoverageFactCounts,
    CoverageGap,
    CoverageNumberCounts,
    CoverageResultV1,
    CriticalFact,
    NotePlanBlock,
    NotePlanV1,
)
from harness.services.note_plan.normalise import (
    canonical_number,
    canonical_unit,
    contains,
    contains_value,
    normalise_text,
)
from harness.services.note_plan.number_words import NUMBER_WORDS
from harness.services.note_plan.number_words import digits as _number_digits
from harness.temporal.interpreter.compose_messages import (
    _neutralise_markers,
    _wrap_external_data,
)

#: The measurement units the number check recognises. A lexicon of the checker, not a setting:
#: a number with any other trailing word ("4 weeks", "2 tablets") is not checked at all, which
#: keeps the check to values a transcription slip turns into a dosing or result error.
_UNITS = (
    "mmol/l", "mg/dl", "mg/l", "ng/l", "ng/ml", "g/dl", "g/l", "u/l", "iu/l", "meq/l", "kg/m2",
    "mmhg", "mcg", "µg", "μg", "ug", "mg", "kg", "ml", "iu", "bpm", "cm", "mm", "°c", "°f",
    "g", "l", "%",
)  # fmt: skip
_UNIT_PATTERN = "|".join(re.escape(unit) for unit in sorted(_UNITS, key=len, reverse=True))
#: A value glued to a word by a comma ("2hr,200ml") is read; "1,000" is never read as "000".
_NUMBER_UNIT = re.compile(
    rf"(?:(?<![\w.,/])|(?<=[a-z],))(?P<value>\d+(?:[.,]\d+)?)\s*(?P<unit>{_UNIT_PATTERN})(?![a-z0-9/])",
    re.IGNORECASE,
)

_LEAD_LABEL = re.compile(r"^\s*\[(?P<label>[SAR]\d+)(?:\s[^\]]*)?\]")
#: The rendered citation-label grammar shared with every port (``tests/contracts/
#: citation-labels.fixture.json``): one source label opening a bracket. Coverage reads a superset
#: through :func:`_inline_labels` — every label in a bracket (``[S9, S34]``) and ledger fact ids
#: (``[E1-F4 dose_change]``), which the shared grammar deliberately leaves to the note text.
_BRACKETED_LABEL = re.compile(r"\[(?P<label>[SAR]\d+)(?:\s[^\]]*)?\]")
#: One source label wherever it stands: a segment, result or upload (``S4``, ``R1``, ``A2``) or a
#: ledger fact (``E1-F4``). An encounter tag (``E1`` in ``[S4 E1]``) is not a label.
_LABEL_TOKEN = re.compile(r"(?<![\w-])(?P<label>[SAR]\d+|E\d+-F\d+)(?![\w-])")
_FACT_TOKEN = re.compile(r"(?<![\w-])E\d+-F\d+(?![\w-])")
#: Any bracket; a citation is a bracket that names at least one label, in any spelling: ``[S4]``,
#: ``[S4 E1 Doctor 00:00]``, ``[S9, S34]``, ``[E1-F4 dose_change, E1-F5 medication]``.
_BRACKET = re.compile(r"\[(?P<body>[^\]]*)\]")
#: A dose per day written as a rate ("1000mg/d", "5 mg/day"): the dose is the number and unit.
#: "mg/dl" is a concentration and is left alone.
_DOSE_PER_DAY = re.compile(
    r"(?<=\d)(?P<unit>\s*(?:mg|mcg|µg|μg|ug|g|ml|iu|milligrams?|micrograms?|grams?))\s*/\s*(?:d|day)"
    r"(?![a-z])",
    re.IGNORECASE,
)
#: A dose with a stray slash after its unit ("1000mg/ -twice daily", "500mg/bd"): the slash is
#: dropped. A unit per volume, weight, area or time ("mg/dl", "mg/kg", "ml/min") is left alone.
_DOSE_TRAILING_SLASH = re.compile(
    r"(?<=\d)(?P<unit>\s*(?:mg|mcg|µg|μg|ug|g|ml|iu|milligrams?|micrograms?|grams?))\s*/+"
    r"(?!\s*(?:d?l|ml|kg|m2|min|hrs?|hours?|h)(?![a-z]))",
    re.IGNORECASE,
)
#: A value as the source states it (after normalisation): "1000", "0.5", "150/95".
_SOURCE_VALUE = re.compile(r"(?<![\w.,/])\d+(?:\.\d+)?(?:/\d+)?(?![\w.,/])")
#: An anchor word worth grounding: letters only, three or more of them.
_ANCHOR_WORD = re.compile(r"[a-z][a-z]{2,}")
#: Words of a multi-word term too generic to stand for it alone: "blood" is not "troponin blood
#: test", and "daily" is not "twice daily" — frequency / duration words name the unit, the
#: qualifier ("twice", "three") carries the meaning, so "TDS" (three times daily) never covers a
#: twice-daily fact. A lexicon of the checker, not a setting.
_GENERIC_TERM_WORDS = frozenset(
    {
        "blood", "test", "tests", "level", "levels", "value", "values", "check", "scan",
        "daily", "times", "time", "per", "day", "days", "week", "weeks", "weekly",
        "hour", "hours", "hourly", "month", "months", "monthly", "dose", "doses",
    }
)  # fmt: skip
#: The words a note names a fact of this kind by, whatever the ledger's term: alternatives.
_KIND_ALTERNATIVES: dict[str, tuple[str, ...]] = {
    "follow_up": ("follow", "review", "revisit", "return", "come back")
}

NumberKey = tuple[str, str]


#: A unit spelling the shared normaliser does not know, directly after a number: "milligrammes",
#: "mgs", "gramme(s)". Synonyms only — never a conversion.
_UNIT_SPELLING = re.compile(
    r"(?<=\d)(?P<gap>\s*)(?P<word>milligrammes?|grammes?|mgs|mcgs)(?![a-z])",
    re.IGNORECASE,
)
_UNIT_SPELLINGS = {
    "milligramme": "mg", "milligrammes": "mg", "mgs": "mg", "mcgs": "mcg",
    "gramme": "g", "grammes": "g",
}  # fmt: skip


def _unit_spelling(match: re.Match[str]) -> str:
    word = match.group("word").lower()
    return f"{match.group('gap')}{_UNIT_SPELLINGS.get(word, word)}"


# --- A dose spoken in English, written in Malayalam script (TASK-1079 round 15 #4) --------------
# The ml-en ASR writes English it hears as Malayalam letters: "metformin ഫിവ് ഹൺഡ്രഡ് മില്ലഗ്രാംസ്"
# is "metformin five hundred milligrams". Only a run of number words FOLLOWED BY A UNIT is read
# ("ടെന് മില്ലഗ്രാംസ്", "Ten് മിലഗ്രാം"): "ഫോർ ഡയബറ്റീസ്" is "for diabetes", never 4. The spellings
# are the ones the ASR writes (e2e rounds 9–15); a lexicon of the checker, not a setting.
_ML_NUMBER_WORDS: dict[str, tuple[str, ...]] = {
    "one": ("വൺ",), "two": ("ടു",), "three": ("ത്രീ",), "four": ("ഫോർ",),
    "five": ("ഫൈവ്", "ഫിവ്"), "six": ("സിക്സ്",), "seven": ("സെവൻ", "സെവന്"),
    "eight": ("എയ്റ്റ്", "എയ്ട്ട്", "എയിറ്റ്"), "nine": ("നൈൻ", "നയൻ", "നൈന്"),
    "ten": ("ടെൻ", "ടെന്"), "twelve": ("ട്വെൽവ്",), "fifteen": ("ഫിഫ്റ്റീൻ",),
    "twenty": ("ട്വന്റി", "ട്വെന്റി"), "thirty": ("തേർട്ടി",), "forty": ("ഫോർട്ടി",),
    "fifty": ("ഫിഫ്റ്റി",), "sixty": ("സിക്സ്റ്റി",), "seventy": ("സെവന്റി", "സെവൻറ്റി"),
    "eighty": ("എയ്റ്റി",), "ninety": ("നൈന്റി", "നയന്റി"),
    "hundred": ("ഹൺഡ്രഡ്", "ഹണ്ട്രഡ്", "ഹൻഡ്രഡ്", "ഹണ്ഡ്രഡ്"),
    "thousand": ("തൗസണ്ട്", "തൗസന്റ്", "തൗസൻഡ്"),
}  # fmt: skip
_ML_UNITS: dict[str, tuple[str, ...]] = {
    "milligrams": (
        "മില്ലഗ്രാംസ്", "മില്ലഗ്രാം", "മിലഗ്രാംസ്", "മിലഗ്രാം", "മില്ലിഗ്രാംസ്", "മില്ലിഗ്രാം",
    ),
    "micrograms": ("മൈക്രോഗ്രാംസ്", "മൈക്രോഗ്രാം"),
    "mg": ("എംജി",),
}  # fmt: skip
_ML_WORD = {
    spelling: word
    for table in (_ML_NUMBER_WORDS, _ML_UNITS)
    for word, spellings in table.items()
    for spelling in spellings
}
_ML_LETTER = "ഀ-ൿ"
#: The joiners an older encoding writes inside a chillu ("ണ്‍" for "ൺ"), read as that chillu.
_ML_CHILLU = {"ണ്‍": "ൺ", "ന്‍": "ൻ", "ര്‍": "ർ", "ല്‍": "ൽ", "ള്‍": "ൾ"}


def _alternation(words: Iterable[str]) -> str:
    return "|".join(re.escape(w) for w in sorted(words, key=len, reverse=True))


_ML_NUMBER = _alternation(s for spellings in _ML_NUMBER_WORDS.values() for s in spellings)
_ML_UNIT = _alternation(s for spellings in _ML_UNITS.values() for s in spellings)
_LATIN_NUMBER = _alternation(NUMBER_WORDS)
#: A number word in either script — a Latin one may carry the stray virama the ASR leaves ("Ten്").
_ANY_NUMBER_WORD = (
    rf"(?:(?<![{_ML_LETTER}\w])(?:{_ML_NUMBER})(?![{_ML_LETTER}])"
    rf"|(?<![{_ML_LETTER}\w])(?:{_LATIN_NUMBER})്?(?![{_ML_LETTER}\w]))"
)
_ML_DOSE = re.compile(
    rf"(?P<run>{_ANY_NUMBER_WORD}(?:[\s-]+(?:and\s+)?{_ANY_NUMBER_WORD})*)\s*"
    rf"(?P<unit>(?<![{_ML_LETTER}\w])(?:{_ML_UNIT})(?![{_ML_LETTER}])"
    r"|\b(?:milligrams?|micrograms?|mg|mcg)\b)",
    re.IGNORECASE,
)
_ML_TOKEN = re.compile(rf"[{_ML_LETTER}]+")


def _latin_dose(match: re.Match[str]) -> str:
    if not _ML_TOKEN.search(match.group(0)):
        return match.group(0)
    run = _ML_TOKEN.sub(lambda m: _ML_WORD.get(m.group(0), m.group(0)), match.group("run"))
    run = run.replace("്", "")
    return f"{run} {_ML_WORD.get(match.group('unit'), match.group('unit'))}"


def _malayalam_doses(text: str) -> str:
    """A dose whose number words or unit the ASR wrote in Malayalam script, in English words."""
    if not _ML_TOKEN.search(text):
        return text
    text = text.replace("‌", "")
    for joined, chillu in _ML_CHILLU.items():
        text = text.replace(joined, chillu)
    return _ML_DOSE.sub(_latin_dose, text.replace("‍", ""))


def _normalise(text: str) -> str:
    """:func:`normalise_text`, with a dose written per day ("1000mg/d") read as the dose, and a
    stray slash after a dose's unit ("1000mg/ -twice") dropped."""
    spelled = _UNIT_SPELLING.sub(_unit_spelling, _number_digits(_malayalam_doses(text)))
    per_day = _DOSE_PER_DAY.sub(r"\g<unit> daily", spelled)
    return normalise_text(_DOSE_TRAILING_SLASH.sub(r"\g<unit> ", per_day))


def extract_numbers(text: str) -> list[NumberKey]:
    """Every ``(value, unit)`` with a recognised unit, normalised, in order, de-duplicated."""
    found = (
        (canonical_number(m.group("value")), canonical_unit(m.group("unit")))
        for m in _NUMBER_UNIT.finditer(_normalise(text))
    )
    return list(dict.fromkeys(found))


def _labels_in(text: str) -> list[str]:
    return list(dict.fromkeys(m.group("label") for m in _LABEL_TOKEN.finditer(text)))


def _without_citations(text: str) -> str:
    """The text with every citation bracket blanked: "[S4 E1]" must not read as the value 4."""
    return _BRACKET.sub(lambda m: " " if _LABEL_TOKEN.search(m.group("body")) else m.group(0), text)


#: TASK-1096 P1 — where a source line comes from. A label names a line of THIS plan's transcript
#: only when the line is the transcript's: the same-day prequel note and the earlier records cite
#: their OWN consultation's labels ("[S3 E1]" of the morning visit), which collide with this
#: encounter's (TASK-1095 §6.1).
SourceProvenance = Literal["transcript", "ledger", "results", "draft", "same_day_prequel", "record"]
_SAME_DAY_PREQUEL_KEY = "same_day_prequel"


@dataclass(frozen=True)
class SourceLine:
    text: str
    provenance: SourceProvenance
    block_key: str


def _provenance(block: NotePlanBlock) -> SourceProvenance:
    if block.role in ("encounter_transcript", "attachment_transcript"):
        return "transcript"
    if block.role == "encounter_ledger":
        return "ledger"
    if block.role == "results":
        return "results"
    if block.role in ("draft_clinician", "draft_ai"):
        return "draft"
    return "same_day_prequel" if block.key == _SAME_DAY_PREQUEL_KEY else "record"


def _source_lines(plan: NotePlanV1) -> tuple[dict[str, list[SourceLine]], set[str]]:
    """Each citation label → the rendered lines that carry it, each with its provenance; plus the
    ledger fact ids (every fact id a ledger line names — the current statement's and any earlier
    one folded onto it)."""
    lines_by_label: dict[str, list[SourceLine]] = {}
    ledger_facts: set[str] = set()
    for block in plan.blocks:
        provenance = _provenance(block)
        for line in block.content.splitlines():
            labels: list[str] = []
            lead = _LEAD_LABEL.match(line)
            if lead:
                labels.append(lead.group("label"))
            labels.extend(_inline_labels(line))
            if block.role == "encounter_ledger":
                facts = _FACT_TOKEN.findall(line)
                labels.extend(facts)
                ledger_facts.update(facts)
            for label in dict.fromkeys(labels):
                lines_by_label.setdefault(label, []).append(SourceLine(line, provenance, block.key))
        # A citation of the block by its name cites every line of it.
        lines = [line for line in block.content.splitlines() if line.strip()]
        if lines:
            lines_by_label.setdefault(f"{_BLOCK}{block.key}", []).extend(
                SourceLine(line, provenance, block.key) for line in lines
            )
    return lines_by_label, ledger_facts


def _source_texts(plan: NotePlanV1) -> tuple[dict[str, list[str]], set[str]]:
    """Each citation label → the rendered lines that carry it, whatever their source (see
    :func:`_source_lines`); plus the ledger fact ids."""
    lines, ledger_facts = _source_lines(plan)
    return {label: [line.text for line in found] for label, found in lines.items()}, ledger_facts


def spoken_rows(plan: NotePlanV1) -> dict[str, str]:
    """TASK-1096 P1 — each transcript label → the transcript row that IS that line (its lead label):
    what was said in this plan's encounters, never a prequel or record sentence citing the same
    label."""
    rows: dict[str, str] = {}
    for label, found in _source_lines(plan)[0].items():
        for line in found:
            lead = _LEAD_LABEL.match(line.text)
            if line.provenance == "transcript" and lead and lead.group("label") == label:
                rows.setdefault(label, line.text)
                break
    return rows


def _inline_labels(text: str) -> list[str]:
    """Every label the citation brackets of ``text`` name, in order."""
    return list(
        dict.fromkeys(
            label for m in _BRACKET.finditer(text) for label in _labels_in(m.group("body"))
        )
    )


def citation_labels(ref: str) -> list[str]:
    """Every source label one ``refs`` entry names (``"E1-F4 dose_change, E1-F5"`` → both); an
    entry naming none (a block's name) is kept as is."""
    return _labels_in(ref) or [ref.strip()]


# --- A citation that names an input block ------------------------------------------------------
# The model sometimes cites a block by its name instead of a line label: ``[pre_summary]``,
# ``[Previous visits]``, ``[Pre-Summary of Medical History]``, ``[Today]``. Such a citation cites
# the whole block it names. It stands in the label maps as ``block:<key>``. A name matches a block
# when, compared as lower-case words, it is the block's key, its label or one ``—`` part of the
# label, or one of them begins the other ("Pre-Summary of Medical History" begins with the key
# "pre summary"). A bracketed name that matches no block, no segment and no fact id is invented.

_BLOCK = "block:"
_PART_SPLIT = re.compile(r"\s*[,;]\s*")
#: A redaction placeholder the note is told to write ("[NAME]", "[ID]") is not a citation: one
#: upper-case token. "[PERSONAL HISTORY]" in a citation's place is an invented source name.
_PLACEHOLDER = re.compile(r"^[A-Z0-9][A-Z0-9_-]*$")
#: A date in a citation's place ("[2025-07-08]") is a record's date the model cited as if it were a
#: source: no input carries it, and it is no placeholder either.
_DATE_SHAPED = re.compile(r"^\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}$")
#: A bracket in a citation's position: at the end of a clause, or before another bracket.
_CITATION_POSITION = re.compile(r"[ \t]*(?:$|[\n.,;:!?)\]]|\[)")
#: A bracket part built only of label-like tokens ("E1 E1", "S E1", "E3") — the shape of a segment
#: or fact label — that names no label: an invented citation, never a redaction placeholder.
_LABEL_LIKE_TOKEN = r"(?:[SAR]\d*|E\d+(?:-F\d+)?)"
_LABEL_SHAPED = re.compile(rf"^{_LABEL_LIKE_TOKEN}(?:\s+{_LABEL_LIKE_TOKEN})*$")

BlockNames = Sequence[tuple[str, str]]


def _name_key(text: str) -> str:
    """A name compared as lower-case words, a plural read as its singular ("Previous visit")."""
    words = re.findall(r"[a-z0-9]+", text.lower())
    return " ".join(w[:-1] if len(w) > 3 and w.endswith("s") else w for w in words)


def _block_names(plan: NotePlanV1) -> BlockNames:
    """``(name, block key)`` for every name a block goes by: its key, its label, the label's parts."""
    names: list[tuple[str, str]] = []
    for block in plan.blocks:
        for name in (block.key, block.label, *re.split(r"\s+[—–]\s+", block.label)):
            key = _name_key(name)
            if key and (key, block.key) not in names:
                names.append((key, block.key))
    return names


def _resolve_name(name: str, names: BlockNames) -> list[str]:
    """The ``block:<key>`` labels a cited name stands for; none when it names no input block."""
    cited = _name_key(name)
    if len(cited) < 3:
        return []
    return list(
        dict.fromkeys(
            f"{_BLOCK}{key}"
            for known, key in names
            if cited == known or cited.startswith(known + " ") or known.startswith(cited + " ")
        )
    )


def _part_citations(part: str, names: BlockNames) -> list[str]:
    return _labels_in(part) or _resolve_name(part, names)


def _bracket_citations(body: str, names: BlockNames) -> list[str]:
    """Every label one citation bracket names, a block name read as its block."""
    return list(
        dict.fromkeys(c for part in _PART_SPLIT.split(body) for c in _part_citations(part, names))
    )


def _inline_citations(text: str, names: BlockNames) -> list[str]:
    """Every label the brackets of ``text`` cite, block names included, in order."""
    return list(
        dict.fromkeys(
            c for m in _BRACKET.finditer(text) for c in _bracket_citations(m.group("body"), names)
        )
    )


def _ref_citations(ref: str, names: BlockNames) -> list[str]:
    """:func:`citation_labels`, with a ref naming a block read as that block."""
    return _labels_in(ref) or _resolve_name(ref.strip().strip("[]"), names) or [ref.strip()]


def _label_shaped(part: str) -> bool:
    """A citation part shaped like a label (and naming none, :func:`_labels_in` being empty)."""
    part = part.strip()
    return (
        bool(_LABEL_SHAPED.match(part)) and any(c.isdigit() for c in part) and not _labels_in(part)
    )


def _label_shaped_citations(text: str) -> list[str]:
    """Every label-shaped citation part the brackets of ``text`` carry, as ``[part]``, in order."""
    return list(
        dict.fromkeys(
            f"[{part.strip()}]"
            for m in _BRACKET.finditer(text)
            for part in _PART_SPLIT.split(m.group("body"))
            if _label_shaped(part)
        )
    )


def _prose_ref(ref: str, names: BlockNames, text: str) -> bool:
    """A ``sources`` entry that is not a citation: no label, no label's shape, no input block's
    name, and never written as a bracket — in the entry or in the section ("Not discussed")."""
    name = ref.strip()
    if not name or name.startswith("[") or _labels_in(name) or _label_shaped(name):
        return False
    if _resolve_name(name, names):
        return False
    return _name_key(name) not in {_name_key(m.group("body")) for m in _BRACKET.finditer(text)}


def _garbled_fact_tags(text: str, known: Collection[str]) -> set[str]:
    """TASK-1079 round 15 #5 — the fact ids no ledger carries written in a citation part beside a
    label that resolves: ``[S63 E2-F63]`` is ``S63`` with its encounter tag ``E2`` garbled into a fact
    id (e2e r15 revisit: eight such "does not resolve" gaps, every sentence citing its line). They
    are no citation — not reported, and taken out of the stored note."""
    garbled: set[str] = set()
    for match in _BRACKET.finditer(text):
        for part in _PART_SPLIT.split(match.group("body")):
            labels = _labels_in(part)
            if any(label in known for label in labels):
                garbled.update(
                    label for label in labels if _FACT_TOKEN.fullmatch(label) and label not in known
                )
    return garbled


def _shown(label: str) -> str:
    return label.removeprefix(_BLOCK)


def _known_labels(plan: NotePlanV1, ledger_facts: Collection[str]) -> set[str]:
    return (
        set(plan.coverage.source_ids)
        | set(ledger_facts)
        | {fact.fact_id for fact in plan.coverage.critical_facts or ()}
        | {f"{_BLOCK}{block.key}" for block in plan.blocks}
    )


#: A ledger line's note that a later fact replaces it: ``E1-F2 medication: … (superseded by E3-F2)``.
_SUPERSEDED_BY = re.compile(r"\(superseded by (?P<id>E\d+-F\d+)\)")


def _expand(labels: Iterable[str], plan: NotePlanV1, texts: Mapping[str, list[str]]) -> list[str]:
    """The labels plus, for each ledger fact id among them, the sources that fact cites: citing a
    fact cites the transcript line it was taken from. A fact its ledger line marks "(superseded by
    E3-F2)" also cites the fact that replaced it — the line the model read names it — and that
    fact's sources in turn."""
    facts = {fact.fact_id: fact for fact in plan.coverage.critical_facts or ()}
    out = list(dict.fromkeys(labels))
    index = 0
    while index < len(out):
        label = out[index]
        index += 1
        if not _FACT_TOKEN.fullmatch(label):
            continue
        lines = texts.get(label, ())
        if label in facts:
            cited = list(facts[label].citations)
        else:
            cited = [inner for line in lines for inner in _inline_labels(line)]
        cited.extend(
            m.group("id")
            for line in lines
            if line.lstrip().startswith(f"{label} ")
            for m in _SUPERSEDED_BY.finditer(line)
        )
        out.extend(inner for inner in dict.fromkeys(cited) if inner not in out)
    return out


def _strip_lead_label(line: str) -> str:
    """A source line without its citation labels (the lead one carries a timestamp)."""
    lead = _LEAD_LABEL.match(line)
    return _without_citations(line[lead.end() :] if lead else line)


def _numbers_present(
    numbers: Iterable[tuple[str, str | None]], note: str, note_numbers: set[NumberKey]
) -> bool:
    for value, unit in numbers:
        if unit:
            if (canonical_number(value), canonical_unit(unit)) not in note_numbers:
                return False
        elif not contains_value(note, value):
            return False
    return True


def _source_numbers(source: str) -> list[tuple[str, str | None]]:
    """Every value the source states — with its unit when it has one, bare otherwise."""
    with_unit = extract_numbers(source)
    bare = [(m.group(0), None) for m in _SOURCE_VALUE.finditer(_normalise(source))]
    return [*with_unit, *bare]


def _anchor_present(
    fact: CriticalFact, note: str, note_numbers: set[NumberKey], source: str, cited: bool
) -> bool:
    """One of the fact's anchors is in the note — literally when an anchor is in its cited source,
    otherwise read off the source (its words in the anchor, its numbers, its citation)."""
    anchors = [anchor for anchor in fact.anchors if anchor.strip()]
    if not anchors:
        return True
    alternatives = _KIND_ALTERNATIVES.get(fact.kind, ())
    if any(contains(note, alternative) for alternative in alternatives):
        return True
    source_text = _normalise(source)
    if not source_text or any(contains(source_text, anchor) for anchor in anchors):
        if any(contains(note, anchor) for anchor in anchors):
            return True
        if fact.kind in _MEDICATION_KINDS and any(_drug_named(note, anchor) for anchor in anchors):
            return True
        return any(
            contains(note, word)
            for anchor in anchors
            for word in _term_words(anchor)
            if not source_text or contains(source_text, word)
        )
    grounded = [
        word
        for anchor in anchors
        for word in _ANCHOR_WORD.findall(_normalise(anchor))
        if contains(source_text, word)
    ]
    if grounded:
        if not any(contains(note, word) for word in grounded):
            return False
    elif not cited and not _advice_paraphrased(fact, anchors, note, source_text):
        return False
    return _numbers_present(_source_numbers(source), note, note_numbers)


#: TASK-1092 w5a N-R19-7 — the fact kinds that are advice: worded freely by the note.
_ADVICE_KINDS = frozenset({"plan"})
#: Words of a spoken line that carry none of its advice ("so keep THEM occasional"). A lexicon of
#: the checker, not a setting.
_ADVICE_FILLER = frozenset(
    "them they this that these those with from your very just also then there here what when "
    "well okay sure".split()
)


def _advice_paraphrased(
    fact: CriticalFact, anchors: Sequence[str], note: str, source_text: str
) -> bool:
    """TASK-1092 w5a N-R19-7 (e2e r19 rerun: "plan fact is not stated in the note: fruit frequency"
    beside "Small portions of fruit are fine, one serving at a time; keep them occasional"): an
    advice fact whose ledger term the cited line never says (S73: "So keep them occasional") is
    stated when the note names one of the term's words AND says what the line says — every content
    word of the line — in its own sentence, cited or not."""
    if fact.kind not in _ADVICE_KINDS or not source_text:
        return False
    named = [
        word
        for anchor in anchors
        for word in _ANCHOR_WORD.findall(_normalise(anchor))
        if len(word) >= 4 and word not in _GENERIC_TERM_WORDS and word not in _EMPTY_TERM_WORDS
    ]
    said = [
        word
        for word in _ANCHOR_WORD.findall(_strip_lead_label(source_text))
        if len(word) >= 4 and word not in _EMPTY_TERM_WORDS and word not in _ADVICE_FILLER
    ]
    return (
        bool(said)
        and any(contains(note, word) for word in named)
        and all(contains(note, word) for word in said)
    )


#: A drug's name as the ASR heard it can carry a merged article or a misspelling ("a statin" →
#: "vastatin"): a name word this long or longer is matched loosely, a shorter one never.
_DRUG_WORD_MIN = 5
_DRUG_MERGED_PREFIX_MAX = 3
_NOTE_WORD = re.compile(r"[a-z]+")


def _edit_distance(a: str, b: str, limit: int) -> int:
    """Levenshtein distance of ``a`` and ``b``, cut short at ``limit + 1``."""
    if abs(len(a) - len(b)) > limit:
        return limit + 1
    previous = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        current = [i]
        for j, cb in enumerate(b, 1):
            current.append(min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (ca != cb)))
        if min(current) > limit:
            return limit + 1
        previous = current
    return previous[-1]


def _drug_word_matches(heard: str, written: str) -> bool:
    """The ledger's drug word ``heard`` names the note's ``written`` one: the heard word is the
    written one behind a short merged prefix ("vastatin" ~ "statin"), or the same word misspelled
    (same first letter, at most two edits — one for a word under eight letters)."""
    if len(written) < _DRUG_WORD_MIN or len(heard) < _DRUG_WORD_MIN:
        return False
    if heard.endswith(written) and len(heard) - len(written) <= _DRUG_MERGED_PREFIX_MAX:
        return True
    if heard[0] != written[0]:
        return False
    limit = 2 if min(len(heard), len(written)) >= 8 else 1
    return _edit_distance(heard, written, limit) <= limit


def _drug_named(note: str, anchor: str) -> bool:
    """Every name word of a medication anchor is in the note, read loosely
    (:func:`_drug_word_matches`); an anchor with no word long enough is never matched so."""
    words = [w for w in _ANCHOR_WORD.findall(_normalise(anchor)) if len(w) >= _DRUG_WORD_MIN]
    if not words:
        return False
    written = set(_NOTE_WORD.findall(note))
    return all(any(_drug_word_matches(word, other) for other in written) for word in words)


def _term_words(anchor: str) -> list[str]:
    """The distinctive words of a MULTI-word anchor; a one-word anchor stands only for itself."""
    words = _ANCHOR_WORD.findall(_normalise(anchor))
    if len(words) < 2:
        return []
    return [word for word in words if word not in _GENERIC_TERM_WORDS]


def _fact_present(
    fact: CriticalFact,
    note: str,
    note_numbers: set[NumberKey],
    source: str = "",
    cited: bool = False,
) -> bool:
    if not _anchor_present(fact, note, note_numbers, source, cited):
        return False
    for number in fact.numbers:
        if number.unit:
            if (canonical_number(number.value), canonical_unit(number.unit)) not in note_numbers:
                return False
        elif not contains_value(note, number.value):
            return False
    return True


#: Words that name nothing a note could state: a fact whose every anchor is built only of them
#: ("will", "perform" — the ledger's key term for "I will order …") is read from its ledger
#: statement instead. A lexicon of the checker, not a setting.
_EMPTY_TERM_WORDS = frozenset(
    {
        "a", "an", "the", "to", "of", "and", "or", "i", "we", "you", "he", "she", "it", "they",
        "is", "am", "are", "was", "were", "be", "been", "will", "shall", "would", "should", "can",
        "could", "may", "might", "must", "going", "go", "goes", "do", "does", "did", "done",
        "doing", "perform", "performs", "performed", "performing", "get", "gets", "got", "need",
        "needs", "needed", "want", "wants", "make", "makes", "made", "let", "lets", "have", "has",
        "had", "patient", "order", "orders", "ordered", "ordering", "plan", "planned", "planning",
    }
)  # fmt: skip
_STATEMENT_WORD = re.compile(r"[A-Za-z][A-Za-z0-9'-]*")


def _names_nothing(anchor: str) -> bool:
    return all(word in _EMPTY_TERM_WORDS for word in _words(anchor))


def _checked_fact(fact: CriticalFact, texts: Mapping[str, list[str]]) -> CriticalFact | None:
    """The fact as coverage checks it. A fact whose anchors all name nothing is anchored on the
    content words of its ledger statement ("I will order a lipid profile and an HbA1c" → "lipid
    profile HbA1c"); with no such statement it says nothing a note could be checked for: none."""
    anchors = [anchor for anchor in fact.anchors if anchor.strip()]
    if not anchors or not all(_names_nothing(anchor) for anchor in anchors):
        return fact
    statement = _ledger_statement(fact.fact_id, texts) or ""
    content = [
        word
        for word in _STATEMENT_WORD.findall(statement)
        if len(word) >= 3
        and word.lower() not in _EMPTY_TERM_WORDS
        and word.lower() not in _NAME_FILLER
    ]
    if not content:
        return None
    return fact.model_copy(update={"anchors": [" ".join(dict.fromkeys(content))]})


def _fact_terms(fact: CriticalFact) -> list[str]:
    terms = [anchor for anchor in fact.anchors if anchor.strip()]
    terms.extend(f"{n.value} {n.unit or ''}".strip() for n in fact.numbers)
    return terms


def _ordered(plan: NotePlanV1, keys: Iterable[str]) -> list[str]:
    wanted = set(keys)
    return [h.key for h in plan.headings if h.key in wanted]


#: The heading words a fact of each kind is filed under, most fitting first (matched at a word
#: start of the heading's title). A lexicon of the checker, not a setting.
#: An allergy falls back to the heading that holds the treatment history, then the history
#: (TASK-1073): a follow-up template with no allergy, medication or subjective heading otherwise
#: filed a missing allergy under no section, so the repair was never asked for it. The gateway's
#: directive names the same section (``fallbackAllergyOwner`` in the note-input composer).
_KIND_HEADINGS: dict[str, tuple[str, ...]] = {
    "allergy": ("allerg", "medication", "subjective", "treatment", "history"),
    "medication": ("medication", "treatment", "drug", "prescri", "subjective"),
    "dose_change": ("plan", "medication", "treatment"),
    "vital": ("vital", "examination", "exam", "objective"),
    "exam": ("examination", "exam", "objective"),
    "result": ("investigation", "result", "objective"),
    "order": ("investigation", "plan"),
    "plan": ("plan",),
    "follow_up": ("follow", "plan"),
    "diagnosis": ("diagnos", "assessment", "impression"),
    "complaint": ("complaint", "presenting", "subjective"),
}


def _gap_section(
    plan: NotePlanV1,
    fact: CriticalFact,
    checked: list[str],
    cited_by: Mapping[str, set[str]],
) -> str | None:
    """The section a missing fact belongs in: its ledger hint, else the heading its kind is filed
    under, else a section citing its source; none when nothing fits (never just the first)."""
    if not checked:
        return None
    if fact.section_hint in checked:
        return fact.section_hint
    # A heading that opens with the word ("Plan of Care") before one that only names it ("Review
    # of Previous Plan").
    for word in _KIND_HEADINGS.get(fact.kind, ()):
        pattern = re.compile(rf"\b{re.escape(word)}")
        titles = [(key, plan.heading_title(key).lower()) for key in checked]
        for key, title in titles:
            if title.startswith(word):
                return key
        for key, title in titles:
            if pattern.search(title):
                return key
    citations = set(fact.citations) | {fact.fact_id}
    for key in checked:
        if cited_by.get(key, set()) & citations:
            return key
    return None


# --- Which statement of a drug / allergen is current -------------------------------------------
# The same rule as the gateway's Today block (``medication-currency.ts``), which the harness cannot
# import: the name is the first word of the fact's key that is neither an instruction verb, a
# filler nor a dose and that the statement also says, else the first such word of the statement;
# a brand joins its generic only through the ledger's own aliases. "Latest" is (encounter, the
# first transcript line the fact cites); at the same line a dose change wins over a plain
# medication statement. An earlier statement with other text is superseded.

_NAME_FILLER = frozenset(
    {
        "a", "an", "the", "to", "from", "of", "and", "or", "with", "at", "in", "on", "for", "by",
        "per", "as", "then", "now", "also", "all", "i", "am", "we", "will", "you", "your", "he",
        "she", "his", "her", "is", "are", "was", "be", "patient", "pt", "has", "have", "had",
        "continue", "continued", "continues", "continuing", "start", "started", "starts",
        "starting", "begin", "began", "begun", "increase", "increased", "increases", "increasing",
        "decrease", "decreased", "decreasing", "reduce", "reduced", "reducing", "raise", "raised",
        "lower", "lowered", "up", "down", "titrate", "titrated", "adjust", "adjusted", "take",
        "takes", "taking", "took", "taken", "stop", "stopped", "stopping", "discontinue",
        "discontinued", "hold", "held", "omit", "resume", "resumed", "restart", "restarted",
        "switch", "switched", "change", "changed", "add", "added", "adding", "prescribe",
        "prescribed", "give", "given", "use", "using", "new", "same", "current", "currently",
        "regular", "regularly", "usual", "medication", "medications", "medicine", "medicines",
        "drug", "drugs", "dose", "doses", "dosage", "t", "tab", "tabs", "tablet", "tablets", "cap",
        "caps", "capsule", "capsules", "inj", "injection", "syp", "syrup", "oral", "po", "mg",
        "mcg", "g", "ml", "iu", "units", "unit", "milligram", "milligrams", "microgram",
        "micrograms", "gram", "grams", "once", "twice", "thrice", "daily", "day", "days", "od",
        "bd", "bid", "tid", "qid", "hs", "nightly", "night", "morning", "evening",
    }
)  # fmt: skip
_ALLERGY_FILLER = frozenset(
    {
        "allergy", "allergies", "allergic", "allergen", "reaction", "reactions", "intolerance",
        "sensitivity", "history", "known", "no", "none", "nkda", "nka", "nil", "any", "denies",
        "drug", "drugs", "food", "medicine", "medicines",
    }
)  # fmt: skip
_ALLERGIC_TO = re.compile(r"\ballerg(?:ic|y|ies)\s+(?:to\s+)?([a-z][a-z-]{2,})")
_MEDICATION_KINDS = frozenset({"medication", "dose_change"})
_LEDGER_STATEMENT = re.compile(r"^\s*(?:[a-z_]+:)?\s*(?P<statement>[^\[]*)")


def _words(text: str) -> list[str]:
    return [word for word in re.split(r"[^a-z0-9]+", text.lower()) if word]


def _name_words(text: str, filler: Collection[str]) -> list[str]:
    return [
        word
        for word in _words(text)
        if len(word) >= 3
        and word[0].isalpha()
        and not any(c.isdigit() for c in word)
        and word not in _NAME_FILLER
        and word not in filler
    ]


def _substance_name(key: str, statement: str, allergy: bool) -> str | None:
    filler = _ALLERGY_FILLER if allergy else frozenset()
    term = key.split(":", 1)[1] if ":" in key else key
    key_words = _name_words(re.sub(r"[_-]+", " ", term), filler)
    said = set(_words(statement))
    found = next((word for word in key_words if word in said), None)
    if found:
        return found
    if allergy:
        named = _ALLERGIC_TO.search(statement.lower())
        if named and named.group(1) not in _ALLERGY_FILLER and named.group(1) not in _NAME_FILLER:
            return named.group(1)
    from_statement = _name_words(statement, filler)
    if from_statement:
        return from_statement[0]
    return key_words[0] if key_words else None


def _ledger_statement(fact_id: str, texts: Mapping[str, list[str]]) -> str | None:
    """The statement a ledger line renders for a fact (``E1-F5 medication: Continue …``)."""
    for line in texts.get(fact_id, ()):
        at = line.find(fact_id)
        match = _LEDGER_STATEMENT.match(line[at + len(fact_id) :])
        if match and match.group("statement").strip():
            return match.group("statement").split(" — ")[0].strip()
    return None


#: A value written with thousands separators ("1,000", "12,500").
_GROUPED_VALUE = re.compile(r"(?<![\d.,])\d{1,3}(?:,\d{3})+(?![\d,]|\.\d)")
_BARE_VALUE = re.compile(r"(?<![\d.,])\d+(?:\.\d+)?(?![\d,]|\.\d)")


def whole_numbers(fact: CriticalFact, texts: Mapping[str, list[str]]) -> CriticalFact:
    """TASK-1079 round 15 #4 — the fact with each number read whole against the statement it was
    taken from. The gateway's statement reader stops at a thousands separator: "Metformin 1,000
    milligrams" gave ``000 mg`` (e2e r15: "metformin dose; 000 mg" reported missing), and "1,500"
    would give ``500``. A value that is the last group of a grouped value its ledger statement (else
    a line it cites) states, and that the statement never states on its own, is that grouped value.
    """
    statement = _ledger_statement(fact.fact_id, texts) or "\n".join(
        _strip_lead_label(line) for label in fact.citations for line in texts.get(label, ())
    )
    grouped = [m.group(0) for m in _GROUPED_VALUE.finditer(statement)]
    if not grouped or not fact.numbers:
        return fact
    alone = set(_BARE_VALUE.findall(_GROUPED_VALUE.sub(" ", statement)))
    numbers = []
    for number in fact.numbers:
        whole = next((g for g in grouped if g.rsplit(",", 1)[1] == number.value), None)
        if whole is not None and number.value not in alone:
            number = number.model_copy(update={"value": whole.replace(",", "")})
        numbers.append(number)
    if numbers == fact.numbers:
        return fact
    return fact.model_copy(
        update={"numbers": list({(n.value, n.unit): n for n in numbers}.values())}
    )


def _first_line(fact: CriticalFact) -> int:
    seqs = [int(label[1:]) for label in fact.citations if re.fullmatch(r"S\d+", label)]
    return min(seqs) if seqs else 2**31


def _root(parent: list[int], index: int) -> int:
    while parent[index] != index:
        parent[index] = parent[parent[index]]
        index = parent[index]
    return index


def superseded_facts(
    facts: Sequence[CriticalFact], texts: Mapping[str, list[str]]
) -> dict[str, str]:
    """Each medication / allergy fact a later statement of the same drug or allergen replaces →
    the fact id of the current statement."""
    out: dict[str, str] = {}
    for allergy, kinds in ((False, _MEDICATION_KINDS), (True, frozenset({"allergy"}))):
        entries = [fact for fact in facts if fact.kind in kinds]
        statements = {
            fact.fact_id: _ledger_statement(fact.fact_id, texts) or " ".join(fact.anchors)
            for fact in entries
        }
        parent = list(range(len(entries)))
        owner: dict[str, int] = {}
        for index, fact in enumerate(entries):
            primary = _substance_name(fact.key, statements[fact.fact_id], allergy)
            if not primary:
                continue
            aliases = [_substance_name(alias, alias, allergy) for alias in fact.anchors[1:]]
            for name in (primary, *aliases):
                if not name:
                    continue
                if name in owner:
                    parent[_root(parent, index)] = _root(parent, owner[name])
                else:
                    owner[name] = index

        groups: dict[int, list[int]] = {}
        for index in range(len(entries)):
            groups.setdefault(_root(parent, index), []).append(index)
        for members in groups.values():
            latest = max(
                members,
                key=lambda i: (
                    entries[i].encounter_seq,
                    _first_line(entries[i]),
                    1 if entries[i].kind == "dose_change" else 0,
                    i,
                ),
            )
            current = " ".join(_words(statements[entries[latest].fact_id]))
            for index in members:
                if " ".join(_words(statements[entries[index].fact_id])) != current:
                    out[entries[index].fact_id] = entries[latest].fact_id
    return out


#: An allergy statement and the agent it names: "allergic to X", "allergy to X", "allergies: X",
#: "X allergy" / "X-allergic". Applied to normalised text.
_ALLERGY_AGENT = (
    re.compile(
        r"\ballerg(?:ic|y|ies)\s+(?:reaction\s+)?(?:to|with)\s+(?:the\s+|a\s+|an\s+)?"
        r"(?P<agent>[a-z][a-z0-9-]{2,})"
    ),
    re.compile(r"\ballerg(?:y|ies)\s*[:–-]\s*(?P<agent>[a-z][a-z0-9-]{2,})"),
    re.compile(r"\b(?P<agent>[a-z][a-z0-9]{2,})[\s-]+allerg(?:y|ies|ic)\b"),
)
#: Words in an agent's position that name no agent ("no known drug allergies", "has allergy").
#: A lexicon of the checker, not a setting.
_NOT_AN_AGENT = frozenset(
    {
        "drug", "drugs", "food", "foods", "known", "any", "medication", "medications", "medicine",
        "medicines", "seasonal", "contact", "skin", "severe", "mild", "the", "his", "her", "their",
        "has", "had", "have", "reported", "documented", "history", "previous", "prior", "new",
        "other", "multiple", "environmental", "patient", "noted", "and", "with", "was", "not",
        "denies", "nil", "none",
    }
)  # fmt: skip
#: A drug named with its dose ("metformin 500 mg"), on normalised text. Weights ("77 kg") and
#: concentrations ("mg/dl") are not doses and are not matched.
_DOSED_DRUG = re.compile(
    r"(?<![\w-])(?P<drug>[a-z][a-z-]{3,})\s+\d+(?:\.\d+)?\s*(?:mg|mcg|g|ml|iu)(?![a-z0-9/])"
)
#: Words before a dose that are not a drug ("increased to 10 mg", "dose of 5 mg"). A lexicon of
#: the checker, not a setting.
_NOT_A_DRUG = frozenset(
    {
        "from", "with", "dose", "doses", "dosage", "about", "around", "total", "only", "daily",
        "then", "than", "once", "twice", "take", "takes", "taking", "took", "given", "give",
        "start", "started", "starting", "increase", "increased", "increasing", "reduce",
        "reduced", "reducing", "decrease", "decreased", "continue", "continued", "continuing",
        "stop", "stopped", "each", "every", "plus", "also", "into", "upto", "over", "under",
        "least", "most", "more", "less", "night", "morning", "evening", "bedtime", "tablet",
        "tablets", "capsule", "capsules", "injection", "units", "unit", "approximately",
        "nearly", "just", "same", "current", "currently", "dosed", "back", "down", "high",
        "low", "further", "additional", "extra", "maximum", "minimum", "usual", "regular",
    }
)  # fmt: skip
#: A vital reading as a note or a transcript states it (normalised text): blood pressure as a
#: paired value ("152/94", or "152 by 94" as it is often spoken), pulse as one value ("88",
#: "88/min"). "PR" is the pulse rate, but an ECG's "PR interval" is not.
#: BUG-094 — spoken "your pressure today is 142 over 90" names a BP with no "blood"; a pressure
#: another word names (pulse, intraocular, venous…) is not one.
_BP_NAME = (
    r"(?<![a-z])(?:bp|b\.p\.?|blood pressure"
    r"|(?<!pulse )(?<!intraocular )(?<!ocular )(?<!eye )(?<!venous )(?<!airway )"
    r"(?<!intracranial )(?<!partial )pressure)(?![a-z])"
)
_VITAL_READINGS: tuple[tuple[str, re.Pattern[str]], ...] = (
    (
        "BP",
        re.compile(
            _BP_NAME + r"[^.;!?\d]{0,30}?"
            r"(?P<high>\d{2,3})\s*(?:/|\bby\b)\s*(?P<low>\d{2,3})(?!\d|\.\d|/)"
        ),
    ),
    (
        "pulse",
        re.compile(
            r"(?<![a-z])(?:pulse(?: rate)?|heart rate|hr|p\.r\.?|pr(?!\s*interval))(?![a-z])"
            r"[^.;!?\d]{0,20}?(?P<value>\d{2,3})(?!\d|\.\d|/\d)"
        ),
    ),
)
_LINE_LABEL = re.compile(r"^\s*\[(?P<label>S\d+)(?:\s+(?P<encounter>E\d+))?[\s\]]")
_CURRENT_VISIT_VITALS = re.compile(
    r"^\s*Vitals measured for the current visit\b(?:\s*\(Encounter (?P<seq>\d+))?", re.IGNORECASE
)
_RESULT_TOKEN = re.compile(r"\[(?P<label>R\d+)\]")
_ENCOUNTER_KEY = re.compile(r"^encounter_(?P<seq>\d+)$")
#: A sentence that dates its reading or calls it an earlier one ("recorded 2025-06-20",
#: "previous", "baseline") is not stating today's reading.
_EARLIER_READING = re.compile(
    r"\b(?:recorded|previous(?:ly)?|prior|earlier|last visit|history|baseline|initial|"
    r"first encounter|on admission)\b|\d{4}-\d{2}-\d{2}|(?<![\d/])\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b"
)
_ANY_BRACKET = re.compile(r"\[[^\]]*\]")
_SENTENCE_BREAK = re.compile(r"(?<=[.!?])\s+|\n+")
#: The vitals a note must date when it cites them to a dated result line ("recorded 2025-06-20"):
#: blood pressure and pulse (:data:`_VITAL_READINGS`), oxygen saturation, temperature and (TASK-1073)
#: respiratory rate.
_DATED_VITAL_READINGS: tuple[tuple[str, re.Pattern[str]], ...] = (
    *_VITAL_READINGS,
    (
        "RR",
        re.compile(
            r"(?<![a-z])(?:rr|resp(?:iratory|iration)? rate|breathing rate)(?![a-z])"
            r"[^.;!?\d]{0,20}?(?P<value>\d{1,2})(?!\d|\.\d|/\d)"
        ),
    ),
    (
        "SpO2",
        re.compile(
            r"(?<![a-z])(?:spo2|sp02|o2 sat(?:uration)?s?|oxygen saturation|saturation|sats?)"
            r"(?![a-z])[^.;!?\d]{0,20}?(?P<value>\d{2,3})(?!\d|\.\d|/\d)"
        ),
    ),
    (
        "Temp",
        re.compile(
            r"(?<![a-z])(?:temp|temperature)(?![a-z])[^.;!?\d]{0,20}?"
            r"(?P<value>\d{2,3}(?:\.\d+)?)(?![\d/])"
        ),
    ),
)
#: The date a result line was recorded on.
_LINE_DATE = re.compile(r"\d{4}-\d{2}-\d{2}|(?<![\d/])\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b")
#: A sentence that says its reading is the clinic's record, not this visit's.
_CLINIC_RECORD = re.compile(r"\b(?:clinic|records?)\b")
#: TASK-1074 item 2 — a heading that holds this visit's examination (where an earlier exam must be dated).
_EXAM_HEADING = re.compile(r"\b(?:exam\w*|vitals?|physical|general condition)\b", re.IGNORECASE)


def _dated_vital_readings(text: str) -> dict[str, list[str]]:
    """Every BP / pulse / SpO2 / temperature reading the (normalised) text states, by vital."""
    found: dict[str, list[str]] = {}
    for vital, pattern in _DATED_VITAL_READINGS:
        for match in pattern.finditer(text):
            value = _reading_value(match)
            if value not in found.setdefault(vital, []):
                found[vital].append(value)
    return {vital: values for vital, values in found.items() if values}


def _sentences(text: str) -> list[str]:
    return [sentence for sentence in _SENTENCE_BREAK.split(text) if sentence.strip()]


def _reading_value(match: re.Match[str]) -> str:
    groups = match.groupdict()
    return f"{groups['high']}/{groups['low']}" if groups.get("high") else groups["value"]


def _readings(text: str) -> dict[str, list[str]]:
    """Every vital reading the (normalised) text states, by vital, in order."""
    found: dict[str, list[str]] = {}
    for vital, pattern in _VITAL_READINGS:
        for match in pattern.finditer(text):
            found.setdefault(vital, [])
            if _reading_value(match) not in found[vital]:
                found[vital].append(_reading_value(match))
    return found


#: TASK-1079 r14 — a spoken line names the blood pressure and reads its value out in the next
#: sentence ("The nurse checked your blood pressure again. It is 146/90, and your pulse is 82", e2e
#: r14 S66): :data:`_VITAL_READINGS` stops at the full stop, so encounter 1's 152/94 counted as this
#: visit's BP. One transcript line is one utterance: its one paired value after the name is the BP.
_BP_NAMED = re.compile(_BP_NAME)
_PAIRED_VALUE = re.compile(r"(?<![\d/.])(?P<high>\d{2,3})\s*/\s*(?P<low>\d{2,3})(?![\d/]|\.\d)")


def _line_readings(text: str) -> dict[str, list[str]]:
    """:func:`_readings` of one (normalised) transcript line, with a BP the line names and reads
    out in a later sentence of the same utterance."""
    found = _readings(text)
    if "BP" in found or not (named := _BP_NAMED.search(text)):
        return found
    pairs = {
        f"{m.group('high')}/{m.group('low')}"
        for m in _PAIRED_VALUE.finditer(text, named.end())
        if int(m.group("high")) > int(m.group("low"))
    }
    if len(pairs) == 1:
        found["BP"] = sorted(pairs)
    return found


def encounter_vitals(content: str) -> set[str]:
    """TASK-1079 r14 — the vitals (BP, pulse, RR, SpO2, temperature) one encounter transcript
    states a reading of."""
    stated: set[str] = set()
    for line in content.splitlines():
        text = _normalise(_strip_lead_label(line))
        stated |= set(_line_readings(text)) | set(_dated_vital_readings(text))
    return stated


def _last_encounter_text(plan: NotePlanV1) -> str:
    """The (normalised, label-free) transcript of the consultation's last encounter — the current
    visit's."""
    blocks = [
        (int(m.group("seq")), block)
        for block in plan.blocks
        if block.role == "encounter_transcript" and (m := _ENCOUNTER_KEY.match(block.key))
    ]
    if not blocks:
        return ""
    _, last = max(blocks, key=lambda item: item[0])
    return _normalise("\n".join(_strip_lead_label(line) for line in last.content.splitlines()))


@dataclass(slots=True)
class _StatedReading:
    """One vital as a source states it: its values, the source that states them ("encounter 1's
    transcript", "the clinic measured at the start of Encounter 2"), the lines that state them,
    and the encounter it is of (``None`` when unknown)."""

    values: list[str]
    source: str
    lines: list[str]
    seq: int | None = None


def _encounter_readings(content: str, seq: int) -> dict[str, _StatedReading]:
    """Every vital one encounter transcript states, with the ``[S17 E1]`` lines that state it."""
    source = f"encounter {seq}'s transcript" if seq else "the encounter's transcript"
    stated: dict[str, _StatedReading] = {}
    for line in content.splitlines():
        label = _LINE_LABEL.match(line)
        cite = (
            f"[{' '.join(p for p in (label.group('label'), label.group('encounter')) if p)}]"
            if label
            else ""
        )
        for vital, values in _line_readings(_normalise(_strip_lead_label(line))).items():
            reading = stated.setdefault(vital, _StatedReading([], source, [], seq or None))
            reading.values.extend(v for v in values if v not in reading.values)
            if cite and cite not in reading.lines:
                reading.lines.append(cite)
    return stated


def _current_readings(plan: NotePlanV1) -> dict[str, _StatedReading]:
    """Per vital, this visit's reading: what the most recent encounter whose transcript states
    that vital states, with the lines that state it.

    Every encounter of a consultation is the same visit, so a reading read out in encounter 1 is
    still the visit's when encounter 2 (a results review) states none. The clinic's typed set and
    the previous visits are not encounters: their readings are the earlier ones it supersedes.
    """
    transcripts = sorted(
        (
            (int(m.group("seq")) if (m := _ENCOUNTER_KEY.match(block.key)) else 0, index, block)
            for index, block in enumerate(plan.blocks)
            if block.role == "encounter_transcript"
        ),
        key=lambda item: (item[0], item[1]),
        reverse=True,
    )
    current: dict[str, _StatedReading] = {}
    for seq, _, block in transcripts:
        for vital, reading in _encounter_readings(block.content, seq).items():
            current.setdefault(vital, reading)
    # Vitals the Today block marks as measured at the current encounter's open are this visit's
    # reading. TASK-1079 r11 — an EARLIER encounter's reading of the same vital is older than them,
    # so they replace it (e2e r11: encounter 1's spoken 150/95 kept counting as encounter 2's
    # reading, so a note with no BP of this visit had no gap, and the gap text read "encounter 1's
    # transcript states BP 142/90, 150/95 [R1] [S8 E1]"). The gateway marks them only when no
    # reading of their own encounter supersedes them; should one still be there, both count.
    for vital, reading in _open_vitals(plan).items():
        spoken = current.get(vital)
        if spoken is None or (
            reading.seq is not None and spoken.seq is not None and spoken.seq < reading.seq
        ):
            current[vital] = reading
            continue
        spoken.values[:0] = [v for v in reading.values if v not in spoken.values]
        spoken.lines[:0] = reading.lines
    return current


def _open_vitals(plan: NotePlanV1) -> dict[str, _StatedReading]:
    """The vitals the Today block marks as measured for the current visit ("Vitals measured for
    the current visit (Encounter 2, …) …: BP 142/90 mmHg [R1]") — the clinic's reading at this
    encounter's open. Only that explicit marker counts; an undated or clinic results line does not.
    """
    stated: dict[str, _StatedReading] = {}
    for block in plan.blocks:
        if block.role != "encounter_ledger":
            continue
        for line in block.content.splitlines():
            if not (marker := _CURRENT_VISIT_VITALS.match(line)):
                continue
            seq = int(marker.group("seq")) if marker.group("seq") else None
            source = (
                f"the vitals the clinic measured at the start of Encounter {seq}"
                if seq
                else "the vitals the clinic measured at this visit's start"
            )
            cites = [f"[{m.group('label')}]" for m in _RESULT_TOKEN.finditer(line)]
            body = _normalise(_ANY_BRACKET.sub(" ", line.split(":", 1)[-1].split(" — ")[0]))
            for vital, values in _readings(body).items():
                reading = stated.setdefault(vital, _StatedReading([], source, [], seq))
                reading.values.extend(v for v in values if v not in reading.values)
                reading.lines.extend(c for c in cites if c not in reading.lines)
    return stated


def _states_reading(note: str, vital: str, value: str) -> bool:
    """The (normalised, label-free) note states this reading, with or without its vital's name."""
    if value in _readings(note).get(vital, ()):
        return True
    if vital == "BP":
        return re.search(rf"(?<![\d/.]){re.escape(value)}(?![\d/]|\.\d)", note) is not None
    return re.search(rf"(?<![\d/.]){re.escape(value)}\s*(?:bpm|/min)", note) is not None


def _allergy_agents(text: str) -> list[str]:
    agents = (
        match.group("agent").strip("-")
        for pattern in _ALLERGY_AGENT
        for match in pattern.finditer(text)
    )
    return list(dict.fromkeys(a for a in agents if a not in _NOT_AN_AGENT))


def _dosed_drugs(text: str) -> list[str]:
    drugs = (match.group("drug").strip("-") for match in _DOSED_DRUG.finditer(text))
    return list(dict.fromkeys(d for d in drugs if d not in _NOT_A_DRUG))


_CITATION_JOIN = re.compile(r"[\s,;]*")


def _cited_clauses(sentence: str, names: BlockNames = ()) -> list[tuple[str, list[str]]]:
    """The sentence cut after each citation: every clause with the labels of the citation(s) that
    directly follow it (a block's name read as the block). Text after the last citation is a
    clause citing nothing of its own."""
    citations = [
        m for m in _BRACKET.finditer(sentence) if _bracket_citations(m.group("body"), names)
    ]
    clauses: list[tuple[str, list[str]]] = []
    start = index = 0
    while index < len(citations):
        first = citations[index]
        labels = _bracket_citations(first.group("body"), names)
        end = first.end()
        index += 1
        while index < len(citations) and _CITATION_JOIN.fullmatch(
            sentence[end : citations[index].start()]
        ):
            labels.extend(_bracket_citations(citations[index].group("body"), names))
            end = citations[index].end()
            index += 1
        clauses.append((sentence[start : first.start()], list(dict.fromkeys(labels))))
        start = end
    clauses.append((sentence[start:], []))
    return clauses


def _input_text(plan: NotePlanV1) -> str:
    """Everything the plan gives the model, normalised and label-free. Lines run together, so a
    reading split across two transcript segments reads as one."""
    facts = plan.coverage.critical_facts or ()
    return _normalise(
        "\n".join(
            [
                _strip_lead_label(line)
                for block in plan.blocks
                for line in block.content.splitlines()
            ]
            + [anchor for fact in facts for anchor in fact.anchors]
            + [number.value for fact in facts for number in fact.numbers]
        )
    )


#: TASK-1146 — a paired value carrying a pressure's unit is a BP whatever names it.
_PRESSURE_WITH_UNIT = re.compile(
    r"(?<![\d/.])(?P<high>\d{2,3})\s*/\s*(?P<low>\d{2,3})\s*mmhg(?![a-z])"
)


def _pressure_stated(text: str, value: str) -> bool:
    """The (normalised) text states this paired value, written "118/76" or spoken "118 by 76"."""
    high, low = value.split("/")
    return re.search(rf"(?<![\d/.]){high}\s*(?:/|\bby\b)\s*{low}(?![\d/]|\.\d)", text) is not None


def _pressure_gaps(
    plan: NotePlanV1, sections: Mapping[str, str], checked: Sequence[str]
) -> tuple[int, list[CoverageGap]]:
    """TASK-1146 — how many blood pressures the checked sections state, and a ``number_mismatch`` gap
    for each one no input states, dated or cited or not (BUG-098: "BP 180/76 [S49 E2]" where S49 says
    "one eighteen over seventy-six"). A date or a citation cannot make a value that is nowhere in the
    inputs an earlier reading. :data:`_NUMBER_UNIT` reads one value, never a pair, so the number check
    above does not see these. The gateway grades the gap by its ``mmhg``: a safety-critical vital.
    """
    corpus = _input_text(plan)
    reading = _current_readings(plan).get("BP")
    instead = ""
    if reading and reading.lines:
        label = reading.lines[0].strip("[]").split()[0]
        instead = f"; {label} states BP {', '.join(reading.values)}"
    total = 0
    gaps: list[CoverageGap] = []
    for key in checked:
        text = _normalise(_ANY_BRACKET.sub(" ", sections.get(key, "")))
        stated = dict.fromkeys(_readings(text).get("BP", ()))
        stated.update(dict.fromkeys(_reading_value(m) for m in _PRESSURE_WITH_UNIT.finditer(text)))
        total += len(stated)
        gaps.extend(
            CoverageGap(
                kind="number_mismatch",
                section_key=key,
                detail=(
                    f"{value} mmhg in {plan.heading_title(key)} is not supported by the sources "
                    f"it cites{instead}."
                ),
            )
            for value in stated
            if not _pressure_stated(corpus, value)
        )
    return total, gaps


def _grounding_gaps(
    plan: NotePlanV1,
    sections: Mapping[str, str],
    checked: Sequence[str],
    texts: Mapping[str, list[str]],
    names: BlockNames = (),
) -> list[CoverageGap]:
    """Safety statements a checked section makes that its sources do not support.

    * An allergy's agent, and a drug named with its dose, must be stated by a source the sentence
      cites — or, when the sentence cites no source label, by some input of the plan. A note that
      pins an earlier visit's allergy on today's "allergic to penicillin" line passes the number and
      citation checks; this is the check that catches it.
    * A blood pressure or pulse a clause cites a source for, in a sentence that does not date it or
      call it an earlier reading, must be stated by that source: "HR 88 bpm [S7]" citing the
      allergy line is ungrounded even though 88 is this visit's pulse.
    * A blood pressure or pulse stated without a date, when the most recent encounter of this
      consultation that states that vital states a different one, is an earlier reading (the
      clinic's open-time vitals, a previous visit) passed off as this visit's. A sentence that dates or qualifies its reading, or
      cites the transcript line that states it, is not.
    * A note that states an earlier blood pressure or pulse — dated or not — and nowhere states
      this visit's has dropped it: a gap in the section stating the earlier one. A note that states no reading of that vital at all is not
      checked here.
    """
    corpus = _input_text(plan)

    def _no_input_states(vital: str, value: str) -> bool:
        # TASK-1146 — such a BP is a number_mismatch gap (:func:`_pressure_gaps`), not this check's.
        return vital == "BP" and not _pressure_stated(corpus, value)

    spoken_roles = ("encounter_transcript", "encounter_ledger", "attachment_transcript")
    spoken_labels = {
        label
        for block in plan.blocks
        if block.role in spoken_roles
        for line in block.content.splitlines()
        for label in _inline_labels(line)
    } | {f"{_BLOCK}{block.key}" for block in plan.blocks if block.role in spoken_roles}
    current = _current_readings(plan)
    # TASK-1074 item 2 — every vital the consultation's transcripts state (any of the five), and the
    # earlier records' text (history and results blocks): an exam reading the transcripts never state
    # but an earlier record does is that record's, whatever the sentence cites.
    spoken_dated = _dated_vital_readings(
        _normalise(
            "\n".join(
                _strip_lead_label(line)
                for block in plan.blocks
                if block.role == "encounter_transcript"
                for line in block.content.splitlines()
            )
        )
    )
    # A results line counts only when it is dated: an undated result (a reading the clinician typed
    # in today) may be this visit's.
    earlier_corpus = _normalise(
        "\n".join(
            _strip_lead_label(line)
            for block in plan.blocks
            if block.role in ("pre_summary", "results")
            for line in block.content.splitlines()
            if block.role == "pre_summary" or _LINE_DATE.search(line)
        )
    )
    whole_note = _normalise(
        _ANY_BRACKET.sub(" ", "\n\n".join(sections.get(h.key, "") for h in plan.headings))
    )

    # This visit's own recorded allergies (the ledger's current allergy facts): an allergen the
    # visit records is grounded even where the sentence cites the wrong line for it.
    recorded = {
        name
        for fact in plan.coverage.critical_facts or ()
        if fact.kind == "allergy"
        for name in (
            _substance_name(
                fact.key, _ledger_statement(fact.fact_id, texts) or " ".join(fact.anchors), True
            ),
            *(_substance_name(alias, alias, True) for alias in fact.anchors[1:]),
        )
        if name
    }
    gaps: list[CoverageGap] = []
    seen: set[tuple[str, str]] = set()

    def _gap(key: str, term: str, detail: str) -> None:
        if (key, term) in seen:
            return
        seen.add((key, term))
        gaps.append(CoverageGap(kind="ungrounded", section_key=key, detail=detail))

    def _cited(labels: Iterable[str]) -> list[str]:
        return [label for label in labels if label in texts]

    def _support(labels: Sequence[str]) -> str:
        return _normalise(
            "\n".join(
                _strip_lead_label(line)
                for label in _cited(_expand(labels, plan, texts))
                for line in texts[label]
            )
        )

    for key in checked:
        title = plan.heading_title(key)
        for sentence in _record_block_sentences(sections.get(key, "")):
            labels = _cited(_inline_citations(sentence, names))
            body = _normalise(_ANY_BRACKET.sub(" ", sentence))
            # An allergen or a dosed drug is checked against the citation that follows it; a
            # clause with no citation of its own, against the sentence's (any input when none).
            for clause, own in _cited_clauses(sentence, names):
                cited_here = _cited(own) or labels
                support = _support(cited_here) if cited_here else corpus
                named = ", ".join(_shown(label) for label in cited_here)
                text = _normalise(_ANY_BRACKET.sub(" ", clause))
                for agent in _allergy_agents(text):
                    if contains(support, agent) or agent in recorded:
                        continue
                    _gap(
                        key,
                        f"allergy:{agent}",
                        (
                            f"{title} states an allergy to {agent}, but {named} does not state it."
                            if cited_here
                            else f"{title} states an allergy to {agent}, which no source states."
                        ),
                    )
                for drug in _dosed_drugs(text):
                    if contains(support, drug):
                        continue
                    _gap(
                        key,
                        f"drug:{drug}",
                        (
                            f"{title} states {drug} with a dose, but {named} does not name it."
                            if cited_here
                            else f"{title} states {drug} with a dose, which no source names."
                        ),
                    )
                # A vital reading the clause cites a source for, stated as this visit's (not dated
                # or called an earlier one): that source states it.
                if (own_cited := _cited(own)) and not _EARLIER_READING.search(body):
                    own_support = _support(own_cited)
                    own_named = ", ".join(_shown(label) for label in own_cited)
                    for vital, values in _readings(text).items():
                        for value in values:
                            if (
                                contains(own_support, value)
                                or (vital == "BP" and _pressure_stated(own_support, value))
                                or _no_input_states(vital, value)
                            ):
                                continue
                            _gap(
                                key,
                                f"{vital}:{value}",
                                f"{title} states {vital} {value}, but {own_named} does not state "
                                "it.",
                            )
                # A vital cited to a DATED result line ("recorded 2025-06-20") is that date's
                # reading: a sentence that neither dates it nor calls it an earlier / clinic record
                # passes an old reading off as this visit's.
                dated_own = [label for label in _cited(own) if label.startswith("R")]
                if dated_own and not (_EARLIER_READING.search(body) or _CLINIC_RECORD.search(body)):
                    stated = _dated_vital_readings(text)
                    for label in dated_own:
                        for line in texts[label]:
                            date = _LINE_DATE.search(line)
                            if not date:
                                continue
                            line_support = _normalise(_strip_lead_label(line))
                            for vital, values in stated.items():
                                # A vital the visit's transcript states is checked against
                                # that reading below; the date check is for the rest.
                                if vital in current:
                                    continue
                                for value in values:
                                    if not contains(line_support, value):
                                        continue
                                    _gap(
                                        key,
                                        f"dated:{vital}:{value}",
                                        f"{title} states {vital} {value} as current; "
                                        f"{_shown(label)} records it on {date.group(0)}. State "
                                        "that date, or say it is the clinic's earlier record.",
                                    )
            # TASK-1074 item 2 — an examination heading stating, undated, a reading of a vital no
            # encounter states that an earlier record carries: the old exam passed off as today's.
            if _EXAM_HEADING.search(title) and not (
                _EARLIER_READING.search(body) or _CLINIC_RECORD.search(body)
            ):
                for vital, values in _dated_vital_readings(body).items():
                    if vital in spoken_dated:
                        continue
                    for value in values:
                        if not contains(earlier_corpus, value):
                            continue
                        _gap(
                            key,
                            f"dated:{vital}:{value}",
                            f"{title} states {vital} {value} as this visit's reading, but no "
                            f"encounter of this consultation states {vital}: it is an earlier "
                            "record's. State its date, or say it is the clinic's earlier record, "
                            "or leave it out.",
                        )
            if not current or _EARLIER_READING.search(body):
                continue
            spoken = _normalise(
                "\n".join(
                    _strip_lead_label(line)
                    for label in labels
                    if label in spoken_labels
                    for line in texts[label]
                )
            )
            for vital, values in _readings(body).items():
                reading = current.get(vital)
                if not reading:
                    continue
                for value in values:
                    if (
                        value in reading.values
                        or contains(spoken, value)
                        or _no_input_states(vital, value)
                    ):
                        continue
                    _gap(
                        key,
                        f"{vital}:{value}",
                        f"{title} states {vital} {value} as this visit's reading, but "
                        f"{_stated_by(reading)} {vital} "
                        f"{', '.join(reading.values)} {' '.join(reading.lines)}".rstrip() + ".",
                    )

    # This visit's reading dropped for an earlier one. TASK-1079 r14 — a value the current (last)
    # encounter's transcript states is this visit's, never the earlier reading (e2e r14: "states
    # BP 146/90 from an earlier reading but not this visit's BP 152/94" — the inverse).
    last_spoken = _last_encounter_text(plan)
    omitted: dict[str, _StatedReading] = {}
    exam = _exam_key(plan, checked)
    for vital, reading in current.items():
        if any(_states_reading(whole_note, vital, value) for value in reading.values):
            continue
        omitted[vital] = reading
        for key in checked:
            # This visit's open vitals belong under the examination: their gap is there.
            if exam is not None and _is_open(reading) and key != exam:
                continue
            section = _normalise(_ANY_BRACKET.sub(" ", sections.get(key, "")))
            earlier = [
                v
                for v in _readings(section).get(vital, ())
                if v not in reading.values
                and not re.search(rf"(?<![\d/.]){re.escape(v)}(?![\d/]|\.\d)", last_spoken)
                and not _no_input_states(vital, v)
            ]
            if not earlier or any((key, f"{vital}:{value}") in seen for value in earlier):
                continue
            _gap(
                key,
                f"{vital}:omitted",
                f"{plan.heading_title(key)} states {vital} {', '.join(earlier)} from an earlier "
                f"reading but not this visit's {vital} {', '.join(reading.values)}, which "
                f"{_stated_by(reading)}"
                + (
                    f" {' '.join(reading.lines)}; state it with that label."
                    if reading.lines
                    else "."
                ),
            )
    if exam is not None:
        gaps.extend(_open_vitals_omitted(plan, exam, omitted, seen))
    return gaps


def _stated_by(reading: _StatedReading) -> str:
    """Who states a reading, as a gap says it: "encounter 1's transcript states", "the vitals the
    clinic measured at the start of Encounter 2 state"."""
    return f"{reading.source} {'state' if _is_open(reading) else 'states'}"


def _is_open(reading: _StatedReading) -> bool:
    """The reading is the clinic's, measured at the current encounter's open."""
    return reading.source.startswith("the vitals the clinic measured")


_PAST_HEADING = re.compile(r"\b(?:past|previous|prior|earlier)\b", re.IGNORECASE)


def _exam_key(plan: NotePlanV1, checked: Sequence[str]) -> str | None:
    """The examination heading of this visit among ``checked`` (never a past one)."""
    return next(
        (
            key
            for key in checked
            if _EXAM_HEADING.search(plan.heading_title(key))
            and not _PAST_HEADING.search(plan.heading_title(key))
        ),
        None,
    )


def _open_vitals_omitted(
    plan: NotePlanV1,
    exam: str,
    omitted: Mapping[str, _StatedReading],
    seen: Collection[tuple[str, str]],
) -> list[CoverageGap]:
    """TASK-1079 r11 — this visit's open vitals (the Today block's current-visit marker) that the
    note states nowhere: one gap, in the examination heading this run writes. They are no ledger
    fact, so no critical fact asks for them: e2e r11 encounter 2 wrote "Not discussed" under
    Clinical Examination Updates in every version and coverage was silent. A vital the heading
    states an earlier reading of already has its own gap there (``{vital}:omitted``)."""
    readings = [
        (vital, reading)
        for vital, reading in omitted.items()
        if _is_open(reading) and (exam, f"{vital}:omitted") not in seen
    ]
    if not readings:
        return []
    stated = ", ".join(f"{vital} {', '.join(reading.values)}" for vital, reading in readings)
    labels = " ".join(dict.fromkeys(label for _, r in readings for label in r.lines))
    title = plan.heading_title(exam)
    return [
        CoverageGap(
            kind="ungrounded",
            section_key=exam,
            detail=(
                f"{title} omits this visit's vitals: no section states {stated}, which "
                f"{readings[0][1].source.removeprefix('the vitals ')} {labels}".rstrip()
                + f". State them under {title} as today's readings, with that label."
            ),
        )
    ]


# --- A superseded dose stated as current --------------------------------------------------------
# The current dose of a drug is what its current statement says: a medication / dose-change fact no
# later statement replaces (:func:`superseded_facts`), and each drug line of a ledger block (the
# Today block's line, never its "previously:" part or a line marked superseded). Every other dose
# an input states for that drug is an earlier one. A note naming the drug with an earlier dose
# states it as current unless the clause says it is not (a history word or a date before it), the
# sentence states the change itself (a change word and the current dose), or it cites only the
# history blocks.

#: A dose stated with the drug it is a dose of ("metformin 500 mg"), on normalised text.
_DRUG_DOSE = re.compile(
    r"(?<![\w-])(?P<drug>[a-z][a-z-]{2,})\s+(?P<value>\d+(?:\.\d+)?)\s*"
    r"(?P<unit>mg|mcg|g|ml|iu)(?![a-z0-9/])"
)
_DOSE_UNITS = frozenset({"mg", "mcg", "g", "ml", "iu"})
#: Words that place a dose in the past. A lexicon of the checker, not a setting.
_EARLIER_DOSE = re.compile(
    r"\b(?:previous(?:ly)?|prior|earlier|formerly|initially|originally|histor(?:y|ical)|past|"
    r"used to|was on|were on|had been|last visit|first visit|supersed\w*|replaced by|no longer)\b"
    r"|\d{4}-\d{2}-\d{2}|(?<![\d/])\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b"
)
#: Words that state a change of dose ("increased from 500 mg to 1000 mg").
_DOSE_CHANGE = re.compile(
    r"\b(?:increas|decreas|reduc|rais|lower|chang|switch|titrat|replac|stop|discontinu)\w*|\bfrom\b"
)
_LEDGER_MEDICATION = re.compile(
    r"^\s*(?P<id>E\d+-F\d+)\s+(?:medication|dose_change):\s*(?P<statement>[^\[]*)"
)
_HISTORY_LABEL = re.compile(r"^\s*history\b", re.IGNORECASE)
_CALLED_CURRENT = re.compile(r"\bcurrent(?:ly)?\b")
_LEAD_PARENTHESIS = re.compile(r"^\s*\((?P<body>[^)]*)\)")


@dataclass(slots=True)
class _CurrentDose:
    """One drug's current doses, and the labels of the statements that state them."""

    doses: dict[NumberKey, None]
    labels: list[str]


def _dose_numbers(text: str) -> list[NumberKey]:
    return [(value, unit) for value, unit in extract_numbers(text) if unit in _DOSE_UNITS]


#: A dose in a statement ("500mg", "5 milligrams"), and where one drug's part of a statement may
#: end and the next one's begin ("and", ";", ", ", ". ").
_STATED_DOSE = re.compile(
    r"\d+(?:\.\d+)?\s*(?:mg|mcg|µg|g|ml|iu|units?|milligrams?|micrograms?|grams?)(?![a-z])",
    re.IGNORECASE,
)
_CLAUSE_BREAK = re.compile(r"\s*[.;,]?\s+and\s+|\s*;\s*|,\s+|\.\s+", re.IGNORECASE)


def _drug_parts(key: str, statement: str) -> list[tuple[str | None, str]]:
    """Each drug a medication statement names, with its own part of the statement: "Amlodipine
    increased to 10mg once daily and Metformin continued at 500mg twice daily" → the amlodipine
    part and the metformin part. A part with no dose of its own stays with the part before it; a
    statement naming one drug (or several drugs not each with a dose) is one part, named as
    :func:`_substance_name` names it. The gateway's ``drugStatements`` splits the same way."""
    parts: list[str] = []
    for piece in _CLAUSE_BREAK.split(statement):
        text = piece.strip().rstrip(".,; ")
        if not text:
            continue
        if parts and not _STATED_DOSE.search(text):
            parts[-1] += f" and {text}"
        else:
            parts.append(text)
    if len(parts) >= 2 and all(_STATED_DOSE.search(part) for part in parts):
        names = [_substance_name("", part, False) for part in parts]
        if all(names) and len(set(names)) == len(names):
            return list(zip(names, parts, strict=True))
    return [(_substance_name(key, statement, False), statement)]


def _current_doses(
    plan: NotePlanV1, superseded: Mapping[str, str], texts: Mapping[str, list[str]]
) -> dict[str, _CurrentDose]:
    """Per drug, the doses of its latest statement (by encounter, then the transcript line it was
    first stated on, a dose change before a plain statement at the same line), and its labels.

    A statement naming several drugs counts once per drug, with only its own part's doses: a
    ledger fact "Amlodipine increased to 10mg … and Metformin continued at 500mg …" gives
    amlodipine 10 mg and metformin 500 mg, never 10 mg / 500 mg to both."""
    statements: list[tuple[str, tuple[int, int, int], list[NumberKey], list[str], str]] = []

    def _add(
        key: str,
        statement: str,
        rank: tuple[int, int, int],
        numbers: Iterable[NumberKey],
        labels: Iterable[str],
        aliases: Iterable[str] = (),
    ) -> None:
        parts = _drug_parts(key, statement)
        labels = list(labels)
        for name, part in parts:
            doses = _dose_numbers(part)
            if len(parts) == 1 and not doses:
                doses = list(numbers)
            if not name or not doses:
                continue
            for drug in (name, *(aliases if len(parts) == 1 else ())):
                if drug:
                    statements.append((drug, rank, doses, labels, " ".join(_words(part))))

    for fact in plan.coverage.critical_facts or ():
        if fact.kind not in _MEDICATION_KINDS or fact.fact_id in superseded:
            continue
        fact = whole_numbers(fact, texts)
        statement = _ledger_statement(fact.fact_id, texts) or " ".join(fact.anchors)
        _add(
            fact.key,
            statement,
            (fact.encounter_seq, _first_line(fact), 1 if fact.kind == "dose_change" else 0),
            [
                (canonical_number(n.value), canonical_unit(n.unit))
                for n in fact.numbers
                if n.unit and canonical_unit(n.unit) in _DOSE_UNITS
            ],
            fact.citations,
            [_substance_name(alias, alias, False) or "" for alias in fact.anchors[1:]],
        )
    for block in plan.blocks:
        if block.role != "encounter_ledger":
            continue
        for line in block.content.splitlines():
            head = line.split(" — ")[0]
            if "(superseded by" in line or not (m := _LEDGER_MEDICATION.match(head)):
                continue
            labels = _inline_labels(head)
            lines = [int(label[1:]) for label in labels if re.fullmatch(r"S\d+", label)]
            _add(
                "",
                m.group("statement").strip(),
                (
                    int(re.match(r"E(\d+)", m.group("id")).group(1)),  # type: ignore[union-attr]
                    min(lines) if lines else 2**31,
                    1 if "dose_change:" in head else 0,
                ),
                (),
                labels,
            )

    if not statements and plan.coverage.critical_facts is None:
        statements.extend(_transcript_dose_statements(plan))

    latest: dict[str, tuple[int, int, int]] = {}
    for drug, rank, _, _, _ in statements:
        latest[drug] = max(latest.get(drug, rank), rank)
    current_text = {(drug, text) for drug, rank, _, _, text in statements if rank == latest[drug]}
    current: dict[str, _CurrentDose] = {}
    for drug, _, doses, labels, text in statements:
        if (drug, text) not in current_text:
            continue
        entry = current.setdefault(drug, _CurrentDose({}, []))
        entry.doses.update(dict.fromkeys(doses))
        entry.labels.extend(label for label in labels if label not in entry.labels)
    return current


#: "increased from 500 mg to 1000 mg": the dose a change names as the one it changed FROM.
_CHANGED_FROM_DOSE = re.compile(r"\bfrom\s+[^.;,]*?(?=\s+to\b)", re.IGNORECASE)
_SPOKEN_SENTENCE = re.compile(r"(?<=[.!?])\s+")


def _transcript_dose_statements(
    plan: NotePlanV1,
) -> list[tuple[str, tuple[int, int, int], list[NumberKey], list[str], str]]:
    """TASK-1092 w4a (e2e r19, F1 / D5) — the statements :func:`_current_doses` reads when the fact
    ledger was NOT produced (``criticalFacts`` absent, no ledger rows): the gateway then sends the
    transcripts verbatim, and every dose check read nothing ("Current medications: Metformin 500 mg
    BD" stored after "I am increasing Metformin to 1000mg"). Each transcript sentence that is no
    question, per drug it names — a word some input states right before a dose ("metformin
    500 mg") — with the doses of that drug's own part of the sentence (up to the next drug named),
    the dose a change names as changed FROM excepted. Ranked like a ledger row: encounter, line,
    a change before a plain statement."""
    drugs: set[str] = set()
    for block in plan.blocks:
        if block.role in ("draft_ai", "draft_clinician"):
            continue
        drugs.update(
            drug
            for drug in _dosed_drugs(_normalise(block.content))
            if drug not in _NAME_FILLER and drug.isalpha()
        )
    if not drugs:
        return []
    named = re.compile(
        r"(?<![\w-])(?:" + "|".join(re.escape(d) for d in sorted(drugs)) + r")(?![\w-])"
    )
    found: list[tuple[str, tuple[int, int, int], list[NumberKey], list[str], str]] = []
    for block in plan.blocks:
        if block.role != "encounter_transcript":
            continue
        block_seq = re.search(r"(\d+)$", block.key)
        for line in block.content.splitlines():
            lead = _LINE_LABEL.match(line)
            if lead is None:
                continue
            label = lead.group("label")
            encounter = lead.group("encounter")
            seq = int(encounter[1:]) if encounter else int(block_seq.group(1)) if block_seq else 0
            for sentence in _SPOKEN_SENTENCE.split(_strip_lead_label(line)):
                if sentence.rstrip().endswith("?"):
                    continue
                text = _normalise(_CHANGED_FROM_DOSE.sub(" ", sentence))
                hits = list(named.finditer(text))
                change = 1 if _DOSE_CHANGE.search(text) else 0
                for index, hit in enumerate(hits):
                    end = hits[index + 1].start() if index + 1 < len(hits) else len(text)
                    part = text[hit.start() : end]
                    doses = _dose_numbers(part)
                    if doses:
                        rank = (seq, int(label[1:]), change)
                        found.append((hit.group(0), rank, doses, [label], " ".join(_words(part))))
    return found


def _earlier_doses(
    plan: NotePlanV1, current: Mapping[str, _CurrentDose]
) -> dict[str, set[NumberKey]]:
    """Per drug, every dose an input states with it that is not a current one."""
    earlier: dict[str, set[NumberKey]] = {}
    for block in plan.blocks:
        for line in block.content.splitlines():
            for m in _DRUG_DOSE.finditer(_normalise(_strip_lead_label(line))):
                entry = current.get(m.group("drug"))
                dose = (canonical_number(m.group("value")), canonical_unit(m.group("unit")))
                if entry and dose not in entry.doses:
                    earlier.setdefault(m.group("drug"), set()).add(dose)
    return earlier


def _history_labels(plan: NotePlanV1) -> set[str]:
    """The ``block:<key>`` labels of the history blocks: the pre-summary and the earlier records."""
    return {
        f"{_BLOCK}{block.key}"
        for block in plan.blocks
        if block.role == "pre_summary"
        and (block.key == "pre_summary" or _HISTORY_LABEL.match(block.label))
    }


def _with_encounter(label: str, texts: Mapping[str, list[str]]) -> str:
    """``S56`` → ``S56 E3`` when its transcript line carries the encounter."""
    for line in texts.get(label, ()):
        m = _LINE_LABEL.match(line)
        if m and m.group("label") == label and m.group("encounter"):
            return f"{label} {m.group('encounter')}"
    return label


def _stale_dose_gaps(
    plan: NotePlanV1,
    sections: Mapping[str, str],
    checked: Sequence[str],
    texts: Mapping[str, list[str]],
    superseded: Mapping[str, str],
    names: BlockNames,
) -> list[CoverageGap]:
    """A drug a checked section states with an earlier dose as if it were the current one."""
    current = _current_doses(plan, superseded, texts)
    earlier = _earlier_doses(plan, current)
    if not earlier:
        return []
    history = _history_labels(plan)
    gaps: list[CoverageGap] = []
    seen: set[tuple[str, str, NumberKey]] = set()
    for key in checked:
        title = plan.heading_title(key)
        # A model that repeats the heading as the section's first words ("Treatment History &
        # Response: …") has not framed the section as history.
        text = re.sub(rf"^\s*{re.escape(title)}\s*:\s*", "", sections.get(key, ""), flags=re.I)
        # The section's sentences that state a change of dose ("Amlodipine was increased to
        # 10mg"): a medication list the section FOLLOWS with that drug's change is not stale; a
        # stale dose stated after the change still is, and so is one the list calls current
        # ("Current medications: amlodipine 5 mg").
        changes = [
            (at, set(_words(body)), set(extract_numbers(body)))
            for at, sentence in enumerate(_record_block_sentences(text))
            if _DOSE_CHANGE.search(body := _normalise(_ANY_BRACKET.sub(" ", sentence)))
        ]
        for position, sentence in enumerate(_record_block_sentences(text)):
            whole = _normalise(_ANY_BRACKET.sub(" ", sentence))
            stated = set(extract_numbers(whole))
            sentence_labels = _inline_citations(sentence, names)
            clauses = _cited_clauses(sentence, names)
            before = ""
            for at, (clause, own) in enumerate(clauses):
                before += " " + clause
                cited = own or sentence_labels
                if cited and all(label in history for label in cited):
                    continue
                if _EARLIER_DOSE.search(_normalise(_ANY_BRACKET.sub(" ", before))):
                    continue
                # "… 500 milligrams twice daily [S9] (superseded by E2-F7)": the parenthesis right
                # after the clause's citation frames its dose as an earlier one.
                after = (
                    _LEAD_PARENTHESIS.match(clauses[at + 1][0]) if at + 1 < len(clauses) else None
                )
                if after and _EARLIER_DOSE.search(_normalise(after.group("body"))):
                    continue
                for m in _DRUG_DOSE.finditer(_normalise(_ANY_BRACKET.sub(" ", clause))):
                    drug = m.group("drug")
                    dose = (canonical_number(m.group("value")), canonical_unit(m.group("unit")))
                    entry = current.get(drug)
                    if not entry or dose not in earlier.get(drug, ()) or (key, drug, dose) in seen:
                        continue
                    if _DOSE_CHANGE.search(whole) and stated & set(entry.doses):
                        continue
                    if any(
                        at > position
                        and not _CALLED_CURRENT.search(whole)
                        and drug in said
                        and numbers & set(entry.doses)
                        for at, said, numbers in changes
                    ):
                        continue
                    seen.add((key, drug, dose))
                    doses = " / ".join(f"{value} {unit}" for value, unit in entry.doses)
                    labels = ", ".join(_with_encounter(label, texts) for label in entry.labels)
                    gaps.append(
                        CoverageGap(
                            kind="ungrounded",
                            section_key=key,
                            detail=(
                                f"{title} states {drug} {dose[0]} {dose[1]} as current; this visit "
                                f"changed it to {doses}" + (f" [{labels}]" if labels else "") + "."
                            ),
                        )
                    )
    return gaps


_WORD_BEFORE = re.compile(r"(?P<word>[a-z][a-z0-9]*)[^a-z0-9\n]{0,3}$")


def _stated_instead(
    section: str, number: NumberKey, labels: Collection[str], texts: Mapping[str, list[str]]
) -> str | None:
    """What a cited source states for the measure an unsupported value is a value of: the note's
    "SpO2 97 %" against a cited "SpO2 98 %" → ``R1 states SpO2 98 %`` (the measure is the word
    before the value, the same unit). None when no cited source states that measure."""
    note = _normalise(_without_citations(section))
    measures = [
        m.group("word")
        for match in _NUMBER_UNIT.finditer(note)
        if (canonical_number(match.group("value")), canonical_unit(match.group("unit"))) == number
        and (m := _WORD_BEFORE.search(note[: match.start()]))
    ]
    if not measures:
        return None
    value, unit = number
    for label in sorted(labels):
        for line in texts.get(label, ()):
            raw = _strip_lead_label(line)
            source = _normalise(raw)
            for match in _NUMBER_UNIT.finditer(source):
                found = canonical_number(match.group("value"))
                if canonical_unit(match.group("unit")) != unit or found == value:
                    continue
                before = _WORD_BEFORE.search(source[: match.start()])
                if before is None or before.group("word") not in measures:
                    continue
                written = re.search(re.escape(before.group("word")), raw, re.IGNORECASE)
                measure = written.group(0) if written else before.group("word")
                return f"{_shown(label)} states {measure} {found} {unit}"
    return None


#: A sentence the note itself labels as an earlier record ("Earlier record (2025-06-20): …",
#: "From the clinic record: …") — the final note's post-pass writes both.
EARLIER_RECORD_LEAD = re.compile(
    r"^\s*(?:[-*•–—]+\s*)?(?:earlier record|from the clinic record)\b", re.IGNORECASE
)
_RECORD_SENTENCE = re.compile(r"(?<=[.!?])(?<!\b[A-Z]\.)\s+|\n+")
#: TASK-1079 item 7 — the label a record block's first sentence carries.
_RECORD_BLOCK_LABEL = re.compile(
    r"^\s*(?:[-*•–—]+\s*)?(?P<label>(?:earlier record|from the clinic record)(?:\s*\([^)]*\))?)"
    r"\s*:",
    re.IGNORECASE,
)
_TRANSCRIPT_CITATION = re.compile(r"\[[^\]]*?(?<![\w-])[SA]\d+(?![\w-])[^\]]*\]")
_RECORD_CITATION = re.compile(r"\[[^\]]*?(?<![\w-])R\d+(?![\w-])[^\]]*\]")


def _record_blocks(
    text: str, split: re.Pattern[str] = _RECORD_SENTENCE
) -> list[tuple[str, str | None]]:
    """``text``'s sentences, each with the record label it is read under: its own, or that of the
    labelled sentence it follows on its line while it cites a record line and no transcript line.
    TASK-1079 L3 — the post-pass writes a record block as ONE sentence (its parts joined with ";"),
    so an uncited sentence after a record is this visit's, never the record's."""
    out: list[tuple[str, str | None]] = []
    for line in text.split("\n"):
        label: str | None = None
        for sentence in split.split(line):
            if not sentence.strip():
                continue
            if m := _RECORD_BLOCK_LABEL.match(sentence):
                label = m.group("label")
            elif label is not None and (
                _TRANSCRIPT_CITATION.search(sentence) or not _RECORD_CITATION.search(sentence)
            ):
                label = None
            out.append((sentence, label))
    return out


def _record_block_sentences(text: str) -> list[str]:
    """``text``'s sentences, a record block's later ones read with the block's label."""
    return [
        sentence if label is None or _RECORD_BLOCK_LABEL.match(sentence) else f"{label}: {sentence}"
        for sentence, label in _record_blocks(text, _SENTENCE_BREAK)
    ]


def _split_earlier_record(text: str) -> tuple[str, str]:
    """``text`` as (its earlier-record sentences — a record block's included — the rest)."""
    earlier: list[str] = []
    rest: list[str] = []
    for sentence, label in _record_blocks(text):
        (earlier if label is not None else rest).append(sentence)
    return "\n".join(earlier), "\n".join(rest)


#: TASK-1077 item 5 — the composer marks the last line of an encounter that Stop cut off.
_CUT_OFF_MARK = "may be cut off"
_CUT_OFF_MIN_WORDS = 5
_CUT_OFF_WORD = re.compile(r"\d+(?:\.\d+)?|[a-z]+")


def cut_off_labels(plan: NotePlanV1) -> set[str]:
    """The last transcript line of each encounter when Stop cut it off: marked so by the composer,
    or an earlier line of the encounter opens with every word of it but its last and goes on
    ("… increasing Metformin to 1.5" after thirty "… increasing Metformin to 1000 milligrams twice
    daily")."""
    labels: set[str] = set()
    for block in plan.blocks:
        if block.role != "encounter_transcript":
            continue
        rows = [row for row in block.content.splitlines() if _LEAD_LABEL.match(row)]
        if len(rows) < 2:
            continue
        lead = _LEAD_LABEL.match(rows[-1])
        assert lead is not None  # noqa: S101 — filtered above
        if _CUT_OFF_MARK in rows[-1]:
            labels.add(lead.group("label"))
            continue
        words = _CUT_OFF_WORD.findall(_strip_lead_label(rows[-1]).lower())
        if len(words) < _CUT_OFF_MIN_WORDS:
            continue
        head = words[:-1]
        for row in rows[:-1]:
            other = _CUT_OFF_WORD.findall(_strip_lead_label(row).lower())
            if len(other) > len(words) and other[: len(head)] == head and other != words:
                labels.add(lead.group("label"))
                break
    return labels


def check_coverage(
    plan: NotePlanV1,
    sections: Mapping[str, str],
    sources: Mapping[str, Sequence[str]],
    *,
    repair_passes: int = 0,
    checked_keys: Collection[str] | None = None,
) -> CoverageResultV1:
    """The coverage of one note. ``sections`` is the WHOLE note (preserved sections included,
    so a fact a clinician already wrote counts as present); numbers and citations are checked
    only in ``checked_keys`` — the sections this run wrote (all headings by default)."""
    if plan.coverage.critical_facts is None:
        # TASK-1092 w4a F1 (e2e r19) — without a ledger the note is not checked, but a dose this
        # visit's own transcript changed and the note still states as current is a medication gap
        # (the transcripts' current doses, ``_transcript_dose_statements``).
        unchecked = _ordered(plan, checked_keys if checked_keys is not None else sections.keys())
        texts, _ = _source_texts(plan)
        stale = _stale_dose_gaps(plan, sections, unchecked, texts, {}, _block_names(plan))
        return CoverageResultV1(
            status="unchecked",
            repair_passes=repair_passes,
            gaps=[
                # TASK-1177 — switched off (workflow, tenant or platform default) is information,
                # not the failure ``ledger_unavailable`` reports.
                (
                    CoverageGap(
                        kind="ledger_disabled",
                        detail="The fact ledger is off for this consultation, so the note was not checked.",
                    )
                    if plan.coverage.ledger == "disabled"
                    else CoverageGap(
                        kind="ledger_unavailable",
                        detail="The fact ledger was not available, so the note was not checked.",
                    )
                ),
                *stale,
            ],
        )

    checked = _ordered(plan, checked_keys if checked_keys is not None else sections.keys())
    texts, ledger_facts = _source_texts(plan)
    known_labels = _known_labels(plan, ledger_facts)
    names = _block_names(plan)
    gaps: list[CoverageGap] = []

    cited_by: dict[str, set[str]] = {
        key: {label for ref in sources.get(key, ()) for label in _ref_citations(ref, names)}
        | set(_inline_citations(sections.get(key, ""), names))
        for key in checked
    }
    # Every label the note cites anywhere — preserved sections included, like the facts.
    note_cites = {
        label for refs in sources.values() for ref in refs for label in _ref_citations(ref, names)
    }
    note_cites |= {
        label for h in plan.headings for label in _inline_citations(sections.get(h.key, ""), names)
    }

    # Critical facts — present anywhere in the note.
    # Citation labels are not note text: "[S4 E1]" must not read as the value 4.
    note = _normalise(
        _without_citations("\n\n".join(sections.get(h.key, "") for h in plan.headings))
    )
    note_numbers = set(extract_numbers(note))
    # TASK-1077 item 5 — a fact read off only a line Stop cut off ("… Metformin to 1.5") is the
    # fragment's: not required, so neither the repair nor the restore writes it.
    cut = cut_off_labels(plan)
    facts = [
        whole_numbers(fact, texts)
        for fact in plan.coverage.critical_facts
        if not (cut and fact.citations and set(fact.citations) <= cut)
    ]
    by_id = {fact.fact_id: fact for fact in facts}

    def _present(fact: CriticalFact) -> bool:
        source = "\n".join(
            _strip_lead_label(line) for label in fact.citations for line in texts.get(label, ())
        )
        return _fact_present(
            fact, note, note_numbers, source, bool(note_cites & set(fact.citations))
        )

    # A medication or allergy statement a later one replaces is not required: the note states the
    # current one. A note stating only the replaced one has the current one missing, and says so.
    superseded = superseded_facts(facts, texts)
    missing: list[str] = []
    for ledger_fact in facts:
        fact = _checked_fact(ledger_fact, texts)
        if fact is None or fact.fact_id in superseded or _present(fact):
            continue
        missing.append(fact.fact_id)
        stated_instead = [
            by_id[old]
            for old, current in superseded.items()
            if current == fact.fact_id and _present(by_id[old])
        ]
        segment_ids = [
            plan.coverage.source_ids[label].id
            for label in fact.citations
            if label in plan.coverage.source_ids
        ]
        gaps.append(
            CoverageGap(
                kind="missing_fact",
                fact_id=fact.fact_id,
                section_key=_gap_section(plan, fact, checked, cited_by),
                segment_ids=segment_ids or None,
                detail=f"{fact.kind} fact is not stated in the note: {'; '.join(_fact_terms(fact))}."
                + "".join(
                    f" The note states only the earlier {'; '.join(_fact_terms(old))}, which it"
                    " replaces."
                    for old in stated_instead
                ),
            )
        )

    # Numbers — every value+unit a checked section states, against what that section cites.
    history = _history_labels(plan)
    # TASK-1076 — a sentence the note labels as the earlier record states the history's numbers.
    history_numbers = set(
        extract_numbers(
            "\n".join(
                block.content
                for block in plan.blocks
                if block.role == "results" or f"{_BLOCK}{block.key}" in history
            )
        )
    )
    number_total = number_matched = 0
    for key in checked:
        stated = extract_numbers(sections.get(key, ""))
        if not stated:
            continue
        earlier_text, current_text = _split_earlier_record(sections.get(key, ""))
        earlier_only = set(extract_numbers(earlier_text)) - set(extract_numbers(current_text))
        # A citation no input carries (an invented label or name) supports nothing and is not
        # read: the numbers are checked against what the section cites besides, or any input.
        labels = {
            label
            for label in _expand(cited_by[key], plan, texts)
            if label in texts or label in known_labels
        } or set(texts)
        # A citation of one history block reads the earlier records as a whole: the pre-summary
        # summarises the clinic's previous-visit records, and a value it left out is still in them.
        if labels & history:
            labels |= history
        support_text = "\n".join(line for label in labels for line in texts.get(label, ()))
        supported = set(extract_numbers(support_text))
        for fact in facts:
            if labels & (set(fact.citations) | {fact.fact_id}):
                supported.update(
                    (canonical_number(n.value), canonical_unit(n.unit)) for n in fact.numbers
                )
        for value, unit in stated:
            number_total += 1
            if (value, unit) in supported or (
                (value, unit) in earlier_only and (value, unit) in history_numbers
            ):
                number_matched += 1
                continue
            instead = (
                _stated_instead(sections.get(key, ""), (value, unit), labels, texts)
                if cited_by[key]
                else None
            )
            gaps.append(
                CoverageGap(
                    kind="number_mismatch",
                    section_key=key,
                    detail=(
                        f"{value} {unit} in {plan.heading_title(key)} is not supported by the "
                        "sources it cites" + (f"; {instead}." if instead else ".")
                    ),
                )
            )
    pressures, pressure_gaps = _pressure_gaps(plan, sections, checked)
    number_total += pressures
    number_matched += pressures - len(pressure_gaps)
    gaps.extend(pressure_gaps)

    # Citations — every label resolves.
    citation_total = citation_resolved = 0
    unresolved: list[str] = []
    for key in checked:
        # Each label a ref names (a one-label ref is reported as written), then any label the
        # section's text cites that no ref names and no input carries.
        cites: list[tuple[str, str]] = []
        for ref in dict.fromkeys(sources.get(key, ())):
            if _prose_ref(ref, names, sections.get(key, "")):
                continue
            ref_labels = _ref_citations(ref, names)
            cites.extend((label, ref if len(ref_labels) == 1 else label) for label in ref_labels)
        named = {label for label, _ in cites}
        cites.extend(
            (label, label)
            for label in _inline_labels(sections.get(key, ""))
            if label not in named and label not in known_labels
        )
        garbled = _garbled_fact_tags(sections.get(key, ""), known_labels)
        # TASK-1079 r17 D7 (owner decision 2026-10-21) — a fact id no ledger carries ("[E1-F19]")
        # names no source, alone or beside a valid label: it is stripped from the stored note
        # silently (`strip_unknown_citations`), never reported. An invented segment label is.
        cites = [
            (label, written)
            for label, written in cites
            if label not in garbled
            and not (_FACT_TOKEN.fullmatch(label) and label not in known_labels)
        ]
        # A label-shaped citation that names nothing ("[E1 E1]"), once, however it was written.
        named_keys = {_name_key(label) for label, _ in cites}
        cites.extend(
            (shaped, shaped)
            for shaped in _label_shaped_citations(sections.get(key, ""))
            if _name_key(shaped) not in named_keys
        )
        for label, written in dict.fromkeys(cites):
            citation_total += 1
            if label in known_labels:
                citation_resolved += 1
                continue
            if written not in unresolved:
                unresolved.append(written)
            gaps.append(
                CoverageGap(
                    kind="unresolved_citation",
                    section_key=key,
                    detail=f"Citation {written} in {plan.heading_title(key)} does not resolve.",
                )
            )

    gaps.extend(_grounding_gaps(plan, sections, checked, texts, names))
    gaps.extend(_stale_dose_gaps(plan, sections, checked, texts, superseded, names))
    # TASK-1119 AC-7 — exempts no label and no date, unlike the stale-dose check above.
    gaps.extend(stopped_drug_gaps(plan, sections, checked, texts))

    return CoverageResultV1(
        status="gaps" if gaps else "complete",
        repair_passes=repair_passes,
        critical_facts=CoverageFactCounts(
            total=len(facts), present=len(facts) - len(missing), missing=missing
        ),
        numbers=CoverageNumberCounts(
            total=number_total,
            matched=number_matched,
            unsupported=number_total - number_matched,
        ),
        citations=CoverageCitationCounts(
            total=citation_total, resolved=citation_resolved, unresolved=unresolved
        ),
        gaps=gaps,
    )


#: A citation with another inside it — the model quoting a ledger line as its citation:
#: ``[E1-F4 allergy: Patient is allergic to penicillin. [S7, S33]]``.
_NESTED_CITATION = re.compile(r"\[(?P<outer>[^\[\]\n]*)\[(?P<inner>[^\[\]\n]*)\]\s*\]")


def _flatten_nested(match: re.Match[str]) -> str:
    """A nested citation as one bracket of the labels it names: the inner citation's (the lines the
    quoted fact cites), else the outer one's; a bracket naming none is left as written."""
    labels = _labels_in(match.group("inner")) or _labels_in(match.group("outer"))
    return f"[{', '.join(labels)}]" if labels else match.group(0)


#: A citation the model never closed: ``[S27`` at the end of a line, nothing after it.
_UNCLOSED_CITATION = re.compile(r"\[(?P<body>[^\[\]\n]*)(?=\n|$)", re.MULTILINE)
#: One part of a citation that names a label ("S27", "S8 E2 Doctor 00:00", "E1-F4 allergy").
_LABEL_PART = re.compile(r"(?:[SAR]\d+|E\d+-F\d+)(?:\s+[^,;]*)?")
#: Two citations separated only by a comma / semicolon: ``[S2], [S5]``.
_CITATION_RUN = re.compile(r"\[(?P<a>[^\[\]\n]*)\][ \t]*[,;][ \t]*\[(?P<b>[^\[\]\n]*)\]")
_COMMA_RUN = re.compile(r",(?:[ \t]*,)+")


def _citation_body(body: str) -> bool:
    parts = [part.strip() for part in _PART_SPLIT.split(body.strip())]
    return bool(parts) and all(_LABEL_PART.fullmatch(part) for part in parts)


def _close_unclosed(match: re.Match[str]) -> str:
    """An unterminated citation, closed — whether its labels resolve is decided by the strip."""
    body = match.group("body").strip()
    return f"[{body}]" if _citation_body(body) else match.group(0)


def _join_run(match: re.Match[str]) -> str:
    a, b = match.group("a").strip(), match.group("b").strip()
    if _citation_body(a) and _citation_body(b):
        return f"[{a}, {b}]"
    return match.group(0)


def _join_citation_runs(text: str) -> str:
    """``[S2], [S5], [S27]`` as one citation, ``[S2, S5, S27]``: a comma between citations is
    not prose, and a reader that strips the brackets would leave ``,,`` behind."""
    while True:
        joined = _CITATION_RUN.sub(_join_run, text)
        if joined == text:
            return text
        text = joined


#: TASK-1092 w5a N-R19-6 — a range of segment labels in one citation part: "S71-S73 E2",
#: "S71–73 E2", "S71 E2-S73 E2".
_LABEL_RANGE = re.compile(
    r"(?<![\w-])(?P<kind>[SA])(?P<a>\d+)(?:\s+(?P<enc_a>E\d+))?\s*[-–—]\s*(?:(?P=kind))?(?P<b>\d+)"
    r"(?:\s+(?P<enc>E\d+))?(?![\w-])"
)
#: The most labels one range is read as: a wider "range" is no citation of lines.
_MAX_RANGE_LABELS = 8


def expand_citation_ranges(plan: NotePlanV1, text: str) -> str:
    """TASK-1092 w5a N-R19-6 (e2e r19 rerun: "Citation [S71-S73 E2] … does not resolve; it was
    removed from the note"): a citation of a RANGE of lines cites each of them — "[S71-S73 E2]" is
    "[S71 E2, S72 E2, S73 E2]" — when every label in it is an input's (and the range is short and
    ascending); otherwise it is left as written, for the strip to take out as before."""
    if "[" not in text or not _LABEL_RANGE.search(text):
        return text
    known = set(plan.coverage.source_ids)

    def _expand(part: re.Match[str]) -> str:
        a, b = int(part.group("a")), int(part.group("b"))
        enc_a, enc = part.group("enc_a"), part.group("enc")
        if b <= a or b - a + 1 > _MAX_RANGE_LABELS or (enc_a and enc and enc_a != enc):
            return part.group(0)
        labels = [f"{part.group('kind')}{n}" for n in range(a, b + 1)]
        if not all(label in known for label in labels):
            return part.group(0)
        tag = enc or enc_a
        return ", ".join(f"{label} {tag}" if tag else label for label in labels)

    def _bracket(m: re.Match[str]) -> str:
        expanded = _LABEL_RANGE.sub(_expand, m.group("body"))
        return f"[{expanded}]" if expanded != m.group("body") else m.group(0)

    return _BRACKET.sub(_bracket, text)


def strip_unknown_citations(plan: NotePlanV1, text: str) -> tuple[str, list[str]]:
    """The text without the citations to a label no input carries (a fact id or segment the model
    made up), and those labels. A citation naming a known label keeps it; so does one naming an
    input block. A bracketed name in a citation's place (closing a clause) that names no input
    block is invented too and is taken out; a redaction placeholder ("[NAME]"), a link, or a
    bracket inside the prose is left as written; a date in a citation's place is taken out. A
    citation with another inside it (a ledger line quoted as the citation) becomes one bracket of
    the labels it names (:func:`_flatten_nested`)."""
    texts, ledger_facts = _source_texts(plan)
    known = _known_labels(plan, ledger_facts)
    names = _block_names(plan)
    removed: list[str] = []

    def _invented_name(part: str, cited_here: bool) -> bool:
        part = part.strip()
        return (
            cited_here
            and len(_name_key(part)) >= 3
            and (_DATE_SHAPED.match(part) is not None or not _PLACEHOLDER.match(part))
            and not _resolve_name(part, names)
        )

    def _clean(match: re.Match[str]) -> str:
        parts = _PART_SPLIT.split(match.group("body"))
        cited_here = _CITATION_POSITION.match(match.string, match.end()) is not None
        kept = []
        rewritten = False
        for part in parts:
            labels = _labels_in(part)
            if labels and not any(label in known for label in labels):
                removed.extend(label for label in labels if label not in removed)
                continue
            if garbled := _garbled_fact_tags(f"[{part}]", known):
                # "S63 E2-F63": the garbled tag goes, the label it stood beside stays.
                part = " ".join(
                    _LABEL_TOKEN.sub(
                        lambda m: "" if m.group("label") in garbled else m.group(0), part
                    ).split()
                )
                rewritten = True
            if not labels and _label_shaped(part):
                if part.strip() not in removed:
                    removed.append(part.strip())
                continue
            if not labels and _invented_name(part, cited_here):
                if part.strip() not in removed:
                    removed.append(part.strip())
                continue
            kept.append(part)
        if len(kept) == len(parts) and not rewritten:
            return match.group(0)
        return f"[{', '.join(part.strip() for part in kept)}]" if kept else ""

    # An unterminated citation is closed, and a comma-separated run of citations is one, before
    # the unknown labels are taken out — so neither a raw "[S27" nor a ",," is left behind.
    text = _NESTED_CITATION.sub(_flatten_nested, text)
    text = _join_citation_runs(_UNCLOSED_CITATION.sub(_close_unclosed, text))
    text = expand_citation_ranges(plan, text)
    cleaned = _BRACKET.sub(_clean, text)
    if removed:
        cleaned = re.sub(r"[ \t]+([.,;:!?])", r"\1", cleaned)
        cleaned = re.sub(r"[ \t]{2,}", " ", cleaned)
        cleaned = _COMMA_RUN.sub(",", cleaned)
        cleaned = re.sub(r"[ \t]+$", "", cleaned, flags=re.MULTILINE)
    return cleaned, removed


#: A ledger annotation or a bare fact id copied into the prose: "(superseded by E2-F7)", "(E1-F6)",
#: "(E1-F7 medication)".
_PROSE_SUPERSEDED = re.compile(r"\(\s*superseded by\s+E\d+-F\d+\s*\)", re.IGNORECASE)
_PROSE_FACT_IDS = re.compile(
    r"[ \t]*\(\s*E\d+-F\d+(?:\s+[a-z_]+)?(?:\s*[,;]\s*E\d+-F\d+(?:\s+[a-z_]+)?)*\s*\)"
)
_SEGMENT_LABEL = re.compile(r"[SAR]\d+")


def _fact_segment_labels(
    fact_id: str, plan: NotePlanV1, texts: Mapping[str, list[str]]
) -> list[str]:
    """The transcript / result / upload labels a ledger fact cites (never another fact id)."""
    for fact in plan.coverage.critical_facts or ():
        if fact.fact_id == fact_id:
            return [label for label in fact.citations if _SEGMENT_LABEL.fullmatch(label)]
    labels: list[str] = []
    for line in texts.get(fact_id, ()):
        part = line[line.find(fact_id) + len(fact_id) :].split(" — ")[0]
        part = _FACT_TOKEN.split(part)[0]
        labels.extend(
            label
            for label in _inline_labels(part)
            if _SEGMENT_LABEL.fullmatch(label) and label not in labels
        )
    return labels


#: The most labels one stored citation names (TASK-1068). A line the clinic repeats (the e2e
#: script read the same exchange eight times) is cited eight times over by the model; the reader
#: needs the first few, and the coverage was checked against all of them before the cut. A
#: rendering rule of the stored note, not a setting.
_MAX_STORED_CITATION_LABELS = 3
#: A label and the encounter tag written right after it: ``S42 E1`` in ``S42 E1 Doctor 03:08``.
_LABEL_WITH_ENCOUNTER = re.compile(
    r"(?<![\w-])(?P<label>[SAR]\d+|E\d+-F\d+)(?![\w-])(?:\s+(?P<encounter>E\d+)(?![\w-]))?"
)
#: A transcript line's lead label with its encounter: ``[S42 E1 Doctor 03:08] …``.
_LEAD_SEGMENT_ENCOUNTER = re.compile(r"^\s*\[(?P<label>S\d+)\s+(?P<encounter>E\d+)(?![\w-])")
#: Two citations side by side, apart only by spaces or a comma / semicolon: ``[S5] [S13]``.
_CITATION_ADJACENT = re.compile(
    r"\[(?P<a>[^\[\]\n]*)\][ \t]*(?:[,;][ \t]*)?\[(?P<b>[^\[\]\n]*)\](?!\()"
)


def _segment_encounters(plan: NotePlanV1) -> dict[str, str]:
    """Each segment label → the encounter its transcript line names; a label two encounters both
    open (never, while labels run on across encounters) names none."""
    found: dict[str, set[str]] = {}
    for block in plan.blocks:
        for line in block.content.splitlines():
            if m := _LEAD_SEGMENT_ENCOUNTER.match(line):
                found.setdefault(m.group("label"), set()).add(m.group("encounter"))
    return {label: next(iter(tags)) for label, tags in found.items() if len(tags) == 1}


def _join_adjacent_citations(text: str) -> str:
    """``[S5] [S13]`` (and ``[S5], [S13]``) as one citation, ``[S5, S13]``."""
    while True:
        joined = _CITATION_ADJACENT.sub(_join_run, text)
        if joined == text:
            return text
        text = joined


def cite_segment_labels_only(plan: NotePlanV1, text: str) -> str:
    """The text as it is stored: its citations name transcript, result and upload lines only.

    Coverage resolves a citation of an input block ("[Today]", "[PRE-SUMMARY]", "[Encounter 1]")
    and of a ledger fact ("[E1-F6]") for checking; the clinician needs neither. A fact id becomes
    the labels of the lines that fact cites, a block or encounter name is taken out wherever it
    stands (a link's text excepted), and a name no input carries in a citation's place is taken out
    too, and a segment label is stored as ``S<n> E<k>`` (see below);
    a redaction placeholder ("[NAME]"), a link or a bracket inside the prose is left alone. A
    ledger annotation copied into the prose ("(superseded by E2-F7)") keeps its meaning without
    the id, and a bare fact id in parentheses is taken out.

    Every label is stored in one form, ``S<n> E<k>`` (TASK-1068): the speaker and time a
    transcript line opens with never reach the note, a bare segment label gains the encounter of
    the transcript line it names, a run of citations (``[S5] [S13]``) is one bracket, a label is
    cited once, and one citation names at most :data:`_MAX_STORED_CITATION_LABELS` labels."""
    texts, _ = _source_texts(plan)
    names = _block_names(plan)
    encounters = _segment_encounters(plan)
    text = _PROSE_SUPERSEDED.sub("(superseded)", text)
    cleaned = _join_adjacent_citations(_PROSE_FACT_IDS.sub("", text))
    changed = cleaned != text

    def _stored_label(label: str, encounter: str | None) -> str:
        if label.startswith("S"):
            encounter = encounters.get(label) or encounter
        return f"{label} {encounter}" if encounter else label

    def _rewrite(match: re.Match[str]) -> str:
        nonlocal changed
        parts = _PART_SPLIT.split(match.group("body"))
        cited_here = _CITATION_POSITION.match(match.string, match.end()) is not None
        # A block's name is a citation wherever it stands ("(2025-07-08) [previous_visits] and"),
        # never a link's text ("[Previous visits](notes)").
        linked = match.string.startswith("(", match.end())
        kept: list[str] = []
        seen: set[str] = set()
        cited = 0

        def _keep(label: str) -> None:
            nonlocal cited
            if label in seen or cited >= _MAX_STORED_CITATION_LABELS:
                return
            seen.add(label)
            cited += 1
            kept.append(label)

        for part in parts:
            if _labels_in(part):
                for m in _LABEL_WITH_ENCOUNTER.finditer(part):
                    label = m.group("label")
                    if _FACT_TOKEN.fullmatch(label):
                        fact_encounter = label.split("-")[0]
                        for inner in _fact_segment_labels(label, plan, texts):
                            _keep(_stored_label(inner, fact_encounter))
                    else:
                        _keep(_stored_label(label, m.group("encounter")))
                continue
            name = part.strip()
            if name and not linked and _resolve_name(name, names):
                continue
            if not cited_here or not name:
                kept.append(part)
                continue
            if _label_shaped(name):
                continue
            if _PLACEHOLDER.match(name) or len(_name_key(name)) < 3:
                kept.append(part)
        if len(kept) == len(parts) and all(k == p for k, p in zip(kept, parts, strict=True)):
            return match.group(0)
        stored = f"[{', '.join(k.strip() for k in kept)}]" if kept else ""
        if stored != match.group(0):
            changed = True
        return stored

    cleaned = _BRACKET.sub(_rewrite, cleaned)
    if changed:
        cleaned = re.sub(r"[ \t]+([.,;:!?])", r"\1", cleaned)
        cleaned = re.sub(r"[ \t]{2,}", " ", cleaned)
        cleaned = _COMMA_RUN.sub(",", cleaned)
    return cleaned


# --- What code derives from the note text (TASK-1069 S1) ---------------------------------------
# The model writes the sections only; a section's sources and the note's redactions are read off
# the text it wrote, so they can never disagree with it and never echo an identifier.

#: A redaction placeholder the finalizer writes in a name's place: one upper-case token of two or
#: more characters ("[NAME]", "[ID]", "[PHONE]") — never a label, a label's shape or a link's text.
_REDACTION_PLACEHOLDER = re.compile(r"^[A-Z][A-Z0-9_-]+$")


def cited_labels(text: str) -> list[str]:
    """A section's ``sources`` as the coverage check reads them, in order, once each: every label
    its citation brackets name (fact ids included), and each bracketed NAME in a citation's place
    as written (``[Today]`` cites that block; ``[Clinic Vitals]``, which no input carries, is then
    reported unresolved). A redaction placeholder, a name under three letters, a label's shape
    (the check reads those itself) and a link's text are not citations."""
    refs: list[str] = []
    for match in _BRACKET.finditer(text):
        cited_here = _CITATION_POSITION.match(match.string, match.end()) is not None
        for part in _PART_SPLIT.split(match.group("body")):
            labels = _labels_in(part)
            if labels:
                refs.extend(labels)
                continue
            name = part.strip()
            if (
                cited_here
                and len(_name_key(name)) >= 3
                and not _label_shaped(name)
                and (_DATE_SHAPED.match(name) is not None or not _PLACEHOLDER.match(name))
            ):
                refs.append(f"[{name}]")
    return list(dict.fromkeys(refs))


def stored_source_labels(text: str) -> list[str]:
    """The transcript / result / upload labels a STORED section cites, in order, once each — its
    ``sources`` entry. Run on the text :func:`cite_segment_labels_only` stored, a fact id has
    already become the labels of the lines it cites."""
    return [label for label in _inline_labels(text) if _SEGMENT_LABEL.fullmatch(label)]


def redaction_placeholders(text: str) -> list[str]:
    """The label of every redaction placeholder in ``text``, one per occurrence, in order."""
    found: list[str] = []
    for match in _BRACKET.finditer(text):
        if match.string.startswith("(", match.end()):
            continue
        for part in _PART_SPLIT.split(match.group("body")):
            name = part.strip()
            if (
                _REDACTION_PLACEHOLDER.match(name)
                and not _labels_in(name)
                and not _label_shaped(name)
            ):
                found.append(name)
    return found


def mark_stripped_citations(result: CoverageResultV1, removed: Collection[str]) -> CoverageResultV1:
    """The coverage, saying of each unresolved citation that was taken out of the note."""
    if not removed:
        return result
    gaps = [
        (
            gap.model_copy(
                update={"detail": gap.detail.removesuffix(".") + "; it was removed from the note."}
            )
            if gap.kind == "unresolved_citation"
            and (m := _UNRESOLVED_CITATION.match(gap.detail))
            and (
                set(_labels_in(m.group("label"))) & set(removed)
                or (
                    not _labels_in(m.group("label"))
                    and _name_key(m.group("label")) in {_name_key(r) for r in removed}
                )
            )
            else gap
        )
        for gap in result.gaps
    ]
    return result.model_copy(update={"gaps": gaps})


def gap_section_keys(plan: NotePlanV1, result: CoverageResultV1) -> list[str]:
    """The sections a repair must regenerate, in template order (none when unchecked)."""
    if result.status != "gaps":
        return []
    return _ordered(plan, (g.section_key for g in result.gaps if g.section_key))


def repair_directive(
    plan: NotePlanV1,
    result: CoverageResultV1,
    section_keys: Sequence[str],
    drafts: Mapping[str, str] | None = None,
) -> str:
    """The directive of the ONE repair call: only the gap sections, and what each must fix.

    ``drafts`` is the text the first pass wrote for those sections. The repair EDITS it — handed
    back, kept sentence by sentence — rather than rewriting the section from a list: measured on
    the summarization model against a live two-encounter replay, a rewrite from fact terms alone
    dropped facts the section already had and rarely restored the missing one. Each missing fact
    is quoted from the source line it cites (a fact naming no rendered line falls back to its
    anchors and values).
    """
    wanted = set(section_keys)
    ordered = _ordered(plan, wanted)
    titles = ", ".join(plan.heading_title(key) for key in ordered)
    facts = {fact.fact_id: fact for fact in plan.coverage.critical_facts or ()}
    texts, _ = _source_texts(plan)
    # Blank lines dropped: the directive stays one paragraph after the shared prefix.
    previous = [
        (key, "\n".join(line for line in (drafts or {}).get(key, "").splitlines() if line.strip()))
        for key in ordered
    ]
    previous = [(key, text) for key, text in previous if text]
    lines = [f"Rewrite only these sections: {titles}."]
    items = _repair_items(plan, result, wanted, facts, texts)
    # The draft (model output) and the review (quoted source lines, Fix lines) are DATA: each is an
    # EXTERNAL_DATA block, so the egress screen judges them as data like the transcript they came
    # from. Outside the blocks the repair carries only this fixed wording. Fenced apart, the review
    # also no longer reads as the rest of the draft's last section.
    review = _external_block(REVIEW_KEY, REVIEW_LABEL, [REVIEW_HEADING, *items])
    if previous:
        lines.append(
            f"Your previous draft of these sections is the {DRAFT_KEY} data section below, and the "
            f"review of it is the {REVIEW_KEY} data section after it. Keep every sentence of the "
            "draft, except what a Fix line asks you to correct, and add each fact the review lists "
            "that the draft left out: one sentence per fact, written in English from its quoted "
            "source line and ending with that label. The review is not note text: none of its "
            "lines, quotes or headings belongs in any section."
        )
        draft: list[str] = []
        for key, text in previous:
            draft.extend([f"## {plan.heading_title(key)}", text])
        lines.extend([_external_block(DRAFT_KEY, DRAFT_LABEL, draft), review])
        return "\n".join(lines)
    lines.append(
        f"The previous draft of these sections left out the facts in the {REVIEW_KEY} data section "
        "below. Write each listed fact into its section, worded from its source line, and end it "
        "with that label. Keep every other fact the section needs. The review is not note text."
    )
    lines.append(review)
    return "\n".join(lines)


def _external_block(key: str, label: str, lines: Sequence[str]) -> str:
    """One composer-shaped ``EXTERNAL_DATA`` block, any marker inside its lines neutralised."""
    return _wrap_external_data(key, label, _neutralise_markers("\n".join(lines)))


# --- Repair instructions copied into the note ---------------------------------------------------
# A model may still copy the repair's own instructions into a section. Code takes them out of the
# stored note before the coverage is checked, so a fact they quoted (with its label) is not counted
# as written. Each pattern is wording only a repair directive or a coverage gap uses; from the
# first one on a line to the end of that line is instruction text (a line the model ran together
# — "… Signatories: Not specified. Add these facts: - plan [S24]: "…"" — keeps what precedes it).

DRAFT_KEY = "previous_draft"
DRAFT_LABEL = "Previous draft"
REVIEW_KEY = "repair_review"
REVIEW_LABEL = "Repair review"
REVIEW_HEADING = "Facts the draft left out:"

#: From the start of the sentence a match is in (a line start, or after ". ").
_SENTENCE_LEAD = r"(?:^|(?<=[.!?]\s))(?:(?![.!?]\s).)*?"
_DIRECTIVE_TEXT = re.compile(
    "|".join(
        (
            r"<<<\s*(?:END_)?(?:PREVIOUS_DRAFT|REPAIR_INSTRUCTIONS)\s*>>>",
            r"<<<\s*(?:END_)?EXTERNAL_DATA\b[^>\n]*>>>",
            r"---\s*(?:Previous draft|Repair review)\s*---",
            r"\bAdd these facts\s*:",
            r"\bFacts the draft left out\s*:",
            r"(?<![\w-])Fix\s*:",
            r"\bRewrite only these sections\b",
            r"\bPrevious draft\s*:",
            r"\bYour previous draft of these sections\b",
            r"\bCitation\s+\[[^\]\n]*\]\s+in\s+.{1,120}?\s+does not resolve\b",
            # A gap's own detail sentence, from the start of that sentence.
            _SENTENCE_LEAD + r"\b(?:is|are) not supported by the sources it cites\b",
            _SENTENCE_LEAD + r"\bas this visit's reading, but encounter \d+'s transcript states\b",
            _SENTENCE_LEAD + r"\bas current; this visit changed it to\b",
            # TASK-1079 N2-C — a regression gap's detail (``regen_guard.REGRESSION_PHRASE``).
            _SENTENCE_LEAD + r"\bthe previous version of this note\b",
            # TASK-1079 N2-B — the note-content rule every plan directive ends with
            # (``NOTE_CONTENT_RULE`` in apps/api's note-input composer).
            r"\bSection text is clinical note text only\b",
            # TASK-1079 decision 4 — the rule's earlier and its tightened wording.
            _SENTENCE_LEAD
            + r"\bwrite \"Not discussed\" only (?:under a heading|when no source states)\b",
            # A fact line: `- plan [S24]: "…"` / `- order, plan [S18] [S42]: "…"`.
            r'(?:^|(?<=\s))-\s+[a-z][a-z_ ,]*(?:\s*\[[^\]\n]+\])+\s*:\s*"',
        )
    )
)


#: TASK-1079 r14 — an instruction that introduces a list: the lines after it are the items it
#: listed (quoted source lines, Fix lines), up to a blank line.
_LIST_HEADING = re.compile(
    r"\bAdd these facts\s*:|\bFacts the draft left out\s*:|---\s*Repair review\s*---"
)


def _unclosed_open(text: str) -> int | None:
    """The position of the last "(" in ``text`` that no ")" after it closes."""
    opened: list[int] = []
    for at, char in enumerate(text):
        if char == "(":
            opened.append(at)
        elif char == ")" and opened:
            opened.pop()
    return opened[-1] if opened else None


def _closing(text: str, depth: int) -> tuple[int | None, int]:
    """The position just after the ")" that brings ``depth`` open parentheses to none, scanning
    ``text``; ``None`` and the depth left when the text does not close them."""
    for at, char in enumerate(text):
        if char == "(":
            depth += 1
        elif char == ")":
            depth -= 1
            if depth == 0:
                return at + 1, 0
    return None, depth


def _join(pieces: Sequence[str]) -> str:
    head, *rest = pieces
    parts = [head.rstrip(" \t-"), *(piece.strip() for piece in rest)]
    return " ".join(part for part in parts if part.strip())


def _cut_line(line: str) -> tuple[str, int, bool, bool]:
    """One line without the instructions copied into it: the text kept, the parentheses an
    instruction opened and the line left open (its block runs on), whether a list heading ends
    the line (its items follow), and whether anything was cut."""
    pieces: list[str] = []
    rest = line
    removed = False
    while (match := _DIRECTIVE_TEXT.search(rest)) is not None:
        removed = True
        head = rest[: match.start()]
        opened = _unclosed_open(head)
        if opened is None:
            # From the instruction to the end of the line is instruction text.
            pieces.append(head)
            listing = (
                bool(_LIST_HEADING.fullmatch(match.group(0))) and not rest[match.end() :].strip()
            )
            return _join(pieces), 0, listing, True
        # TASK-1079 r14 — "… occasional [S77 E2] (Facts the draft left out:" (e2e r14 v1): the
        # instruction is the parenthesis it opened, the "(" with it, up to the ")" that closes it.
        pieces.append(head[:opened])
        close, depth = _closing(rest[opened:], 0)
        if close is None:
            return _join(pieces), depth, False, True
        rest = rest[opened + close :]
    if not removed:
        return line, 0, False, False
    pieces.append(rest)
    return _join(pieces), 0, False, True


def strip_repair_directives(text: str) -> tuple[str, bool]:
    """The section without any repair instruction copied into it, and whether one was.

    Each line is cut at the first instruction pattern; a line left empty is dropped. TASK-1079 r14
    — the copied block goes whole: an instruction inside a "(" it opened runs to the ")" that closes
    it, over as many lines as it takes (to the end of the section when none does), and a list
    heading ("Facts the draft left out:") takes the lines it listed, up to a blank line. e2e r14 v1
    kept "… occasional [S77 E2] (" and the six quoted transcript lines the review had listed."""
    kept: list[str] = []
    removed = False
    depth = 0
    listing = False
    for line in text.splitlines():
        if depth:
            close, depth = _closing(line, depth)
            if close is None:
                continue
            line = line[close:]
            if not line.strip():
                continue
        elif listing:
            if line.strip():
                continue
            listing = False
        head, depth, listing, cut = _cut_line(line)
        removed = removed or cut
        if not cut or head.strip():
            kept.append(head)
    if not removed:
        return text, False
    return "\n".join(kept).strip(), True


#: The detail every :func:`directive_leak_gap` ends with.
_LEAK_DETAIL = "repeated the repair instructions as note text; they were removed from the note."


def directive_leak_gap(plan: NotePlanV1, section_key: str) -> CoverageGap:
    """The gap that says a section's copied repair instructions were taken out of the note."""
    return CoverageGap(
        kind="ungrounded",
        section_key=section_key,
        detail=f"{plan.heading_title(section_key)} {_LEAK_DETAIL}",
    )


def is_directive_leak_gap(gap: CoverageGap) -> bool:
    """TASK-1079 r14 — the gap is :func:`directive_leak_gap`'s: it reports text taken out of the
    note, so no recheck of the stored note can find it closed."""
    return gap.kind == "ungrounded" and gap.detail.endswith(_LEAK_DETAIL)


_UNRESOLVED_CITATION = re.compile(r"^Citation (?P<label>.+?) in (?P<title>.+) does not resolve\.$")
_UNSUPPORTED_NUMBER = re.compile(
    r"^(?P<value>.+?) in (?P<title>.+?) is not supported by the sources it cites"
    r"(?:; (?P<instead>.+))?\.$"
)


def _quoted_source(fact: CriticalFact, texts: Mapping[str, list[str]]) -> str:
    """The fact's source lines, each once: the line its label LEADS (the transcript, result or
    upload line itself), never a restatement elsewhere that only cites it (the Today block)."""
    quoted: list[str] = []
    for label in fact.citations:
        candidates = texts.get(label, ())
        lead = [
            line
            for line in candidates
            if (m := _LEAD_LABEL.match(line)) and m.group("label") == label
        ]
        for line in lead or candidates:
            text = " ".join(_strip_lead_label(line).split())
            if text and text not in quoted:
                quoted.append(text)
    return " ".join(quoted).strip()


def _repair_items(
    plan: NotePlanV1,
    result: CoverageResultV1,
    wanted: Collection[str],
    facts: Mapping[str, CriticalFact],
    texts: Mapping[str, list[str]],
) -> list[str]:
    """The repair's fact and Fix lines, each said once.

    Missing facts that quote the same source line share one quote (``- order, plan [S18]: "…"``);
    a citation that does not resolve is one Fix line naming every section it was used in; the
    unsupported numbers of one section are one Fix line, naming what a cited source states
    instead where the check found it; any other Fix is listed once.
    """
    items: list[str] = []
    quotes: dict[str, int] = {}
    kinds: dict[str, list[str]] = {}
    citations: dict[str, list[str]] = {}
    citation_at: dict[str, int] = {}
    numbers: dict[str, list[str]] = {}
    number_at: dict[str, int] = {}
    instead: dict[str, list[str]] = {}
    seen_fixes: set[str] = set()
    for gap in result.gaps:
        if gap.section_key not in wanted:
            continue
        if gap.kind == "missing_fact" and gap.fact_id is not None and gap.fact_id in facts:
            fact = facts[gap.fact_id]
            kind = fact.kind.replace("_", " ")
            labels = " ".join(f"[{label}]" for label in fact.citations)
            quoted = _quoted_source(fact, texts)
            if not quoted:
                items.append(f"- {kind}: {'; '.join(_fact_terms(fact))} {labels}".rstrip())
                continue
            key = f"{labels}\u0000{quoted}"
            if key in quotes:
                if kind not in kinds[key]:
                    kinds[key].append(kind)
                continue
            quotes[key] = len(items)
            kinds[key] = [kind]
            items.append(key)
        elif gap.kind == "unresolved_citation" and (m := _UNRESOLVED_CITATION.match(gap.detail)):
            label, title = m.group("label"), m.group("title")
            if label not in citations:
                citations[label] = []
                citation_at[label] = len(items)
                items.append("")
            if title not in citations[label]:
                citations[label].append(title)
        elif gap.kind == "number_mismatch" and (m := _UNSUPPORTED_NUMBER.match(gap.detail)):
            value, title = m.group("value"), m.group("title")
            if title not in numbers:
                numbers[title] = []
                instead[title] = []
                number_at[title] = len(items)
                items.append("")
            if value not in numbers[title]:
                numbers[title].append(value)
            if m.group("instead") and m.group("instead") not in instead[title]:
                instead[title].append(m.group("instead"))
        elif gap.kind in ("number_mismatch", "unresolved_citation", "ungrounded"):
            if gap.detail not in seen_fixes:
                seen_fixes.add(gap.detail)
                items.append(f"- Fix: {gap.detail}")
    for key, index in quotes.items():
        labels, quoted = key.split("\u0000", 1)
        items[index] = f'- {", ".join(kinds[key])} {labels}: "{quoted}"'
    for label, index in citation_at.items():
        items[index] = f"- Fix: Citation {label} in {', '.join(citations[label])} does not resolve."
    for title, index in number_at.items():
        values = numbers[title]
        verb = "is" if len(values) == 1 else "are"
        stated = "".join(f"; {said}" for said in instead[title])
        items[index] = (
            f"- Fix: {', '.join(values)} in {title} {verb} not supported by the sources it "
            f"cites{stated}."
        )
    return items
