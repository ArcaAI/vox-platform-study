"""The final note's deterministic post-pass (TASK-1074 items 4 and 5). Pure; no model call.

Applied to the regenerated sections after the repair and the citation clean-up, before the sections
are merged into the stored note:

1. **Same-section repeats collapse** (owner decision 2026-10-18, amending TASK-1001 "flag, never drop"
   for repeats). A sentence a section states again — verbatim once citations, list markers, case and
   spacing are set aside — is written once, carrying every label its copies cited; so is a clause a
   comma-separated run repeats ("X [S4 E1], X [S12 E1], …" → "X [S4 E1, S12 E1]"). A sentence that
   differs in a word or a number is a different sentence and stays.
2. **Repeated content is routed to its home section**: a demographics / identifiers section does not
   repeat a non-identity sentence another section states. Every other cross-section repeat keeps the
   TASK-1001 treatment (flagged at publish, never dropped here).
3. **Dated history stays history** (item 5): in a section for THIS visit's findings, plan, orders or
   consent, a sentence that cites no source label and restates a line of a ``History (not this
   consultation)`` block is labelled ``Earlier record (<date>): …`` — the date of that clinic entry,
   else the date the line itself carries, else none. e2e r3 L3 stored "To perform TG, ATG review with
   reports on 17/07/2025." under Plan of Care and "High Risk consent required, ICU." under Patient
   Education & Consent, both copied from 2025 clinic case sheets.
4. **An earlier examination stays an earlier record** (TASK-1075 item 2): in an examination / vitals
   section, a sentence that cites no transcript line and states a reading no encounter states that a
   ``History`` entry (a dated clinic sheet, the results) carries — or whose words one entry carries —
   is labelled ``Earlier record (<dates>): …``, most recent first. e2e r4 stored "Pulse rate (PR) 84
   B/M, Blood Pressure (B/M) 100/80 MMHG, SpO2 97 %." (two sheets) and "Respiratory System: NVBS, NO
   ADDED SOUNDS." (one value per line of the sheet) as today's examination.
5. **A citation names a line that supports it** (TASK-1075 item 3): a clause naming a dosed drug none
   of its cited lines names loses that citation; when every such drug is in an earlier record, the
   clause is its own sentence, ``From the clinic record (<date>): …``. e2e r4 stored the clinic's
   medication list as "Current medications … [S6 E1, S7 E1, S18 E1]".
6. **An input block's title is not note text** (TASK-1075 item 5): a line that is only the title of a
   history block ("Pre-Summary of Medical History") is removed.

TASK-1076 (e2e r5) widens three of them and adds five:

* rule 3 applies to every section but a past/previous-history one (Treatment History, History of
  Illness, Family History included), matches one dated entry as a whole as well as one line, leaves a
  sentence the transcript states alone, and splits an uncited clinic tail off a cited sentence;
* rule 5 holds for every cited clause: one none of whose content words or numbers its lines state is
  re-cited to the transcript line that states it, written as the clinic record, or left uncited and
  flagged (not in a reasoning section); a number its lines lack gains the line that states it;
* a sentence citing only an EARLIER encounter of the consultation, in a findings / examination /
  complaints section, is ``Encounter 1 (<time>): …``;
* an interval section states the time since the previous encounter, never the follow-up interval;
* first person copied from the transcript is written in the third person;
* a drug stated at the dose a change set, with no word of the change, says what it changed from;
* an uncited negative nothing states is removed, and flagged.

TASK-1077 (e2e r6) adds, never touching the template's sections, headings or order: internal block
tags ("[PRE_VISITS]") out and LaTeX / HTML units as text; a composed directive copied into the note
out; "(Encounter N)" written as the citation it stands for, and an earlier encounter's uncited reading
as that encounter's; "increased to X" says what it was increased from; a statement read off the last
line Stop cut off out; an allergy or clinic record under consent, and a result under the examination
or the illness, moved to their own section; a transcript line copied as a diagnosis written as the
finding; short and undated clinic items labelled and dated.

TASK-1078 (e2e r7) adds, the template still untouched: a clinic label lands on the clause's own
sentence, never the next one or on nothing; a dose a change replaced is not stated as current; a
composed directive row ("Vitals stated in this consultation: none. Every vital …") out; raw clinic
entry headers out; a clinic reading cited to the results block, and past history, carry the
record's date; repeats differing only in person / inflection / a conjunction collapse, a merged
citation keeps the stored cap, a heading repeated as its body's lead goes; an education or
treatment-history copy of its home section's sentence goes; a history of illness with nothing of
this visit opens with today's complaint; a result moved to its home is read against that home's
statements of THIS visit only.

TASK-1079 (e2e r8) adds, the template still untouched: a model's note on its draft out; the
composed "Vitals stated in this consultation:" lead and "vitals are not specified" out (readings
kept, restored readings written without the lead); a greeting out and a bare "S11 E1" a citation;
"$0.81 \\text{ mg/dL}$" as "0.81 mg/dL"; the illness does not repeat the complaint verbatim (when it
states something else of this visit); plan and follow-up never carry the same sentence (never
emptying a section); one "Earlier record (<date>)" label per block, every clinic label in that form
and dated, clinic vitals labelled in every section; an earlier record under the current examination
moved to its record home; one "Not discussed"; a short map of clinic misspellings corrected.

TASK-1079 round 9 (local e2e, 2026-10-19) adds, the template still untouched: a ledger row's
"E1-F6 order:" out and a leading citation written at its sentence's end (D1); an earlier record's
medicine is not current — "currently on" → "was on", the live note's rule ported (D3); "Previous
record noted …" labelled as the dated record it restates (D4); owner decision 8 — the illness
never copies the complaint, also when it states nothing else of this visit, which retires
TASK-1078 item 3 (D6); the patient's complaint under the investigations moved to the illness /
complaint, or out when the note states it (D7); an earlier encounter's uncited complaint under a
complaint section that encounter's, cited; one reading written once; a follow-up the follow-up
section states not repeated under the plan, owner decision 9 (D8).

TASK-1094 round 3 (lane R3-A, local e2e on gemma-4-e2b) adds, the template still untouched: a dose
the note binds to a drug the sources name but never bind that dose to, or a dose an ASR fragment
introduced ("Starting Metformin as in 75mg"), is removed with its part of the sentence and raised as
a safety-critical medication gap (:mod:`drug_dose_binding`); a courtesy or turn fragment ("Thank the
patient, Dr.", "Please sit down", "Yes, Dr.") out and "Please <do>" written as "Advised to <do>",
also on a line the restore writes back; a near-verbatim paste marked by a companion's "says" or a
spoken "one-thousand twice" out; an earlier encounter's complaint out of this visit's
investigations; a "No" to a question the ASR wrote without its "?" is a denial, and the denial is
written whenever no sentence negates it.

:func:`restore_missing_facts` then writes a critical fact (or a Today-block statement) the note leaves
out into its home section from the ledger (TASK-1078: and today's spoken result and "come back with
the results" from the transcript), and :func:`settle_coverage` drops the gaps that closed.
"""

from __future__ import annotations

import re
from collections.abc import Callable, Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass, field

from harness.services.note_plan.coverage import (
    _ANY_BRACKET,
    _DOSE_CHANGE,
    _DRUG_DOSE,
    _EARLIER_DOSE,
    _LABEL_WITH_ENCOUNTER,
    _LEAD_LABEL,
    _MAX_STORED_CITATION_LABELS,
    EARLIER_RECORD_LEAD,
    _current_doses,
    _dated_vital_readings,
    _dosed_drugs,
    _edit_distance,
    _expand,
    _gap_section,
    _labels_in,
    _ledger_statement,
    _normalise,
    _readings,
    _segment_encounters,
    _source_texts,
    _strip_lead_label,
    _substance_name,
    _with_encounter,
    check_coverage,
    cited_labels,
    cut_off_labels,
    encounter_vitals,
    is_directive_leak_gap,
    spoken_rows,
    superseded_facts,
)
from harness.services.note_plan.denial_polarity import denied_findings_out, is_polarity_gap
from harness.services.note_plan.drug_dose_binding import DoseSources, dose_sources, is_fragment
from harness.services.note_plan.drug_dose_binding import describe as describe_binding
from harness.services.note_plan.drug_dose_binding import kept_parts as kept_dose_parts
from harness.services.note_plan.drug_dose_binding import split_parts as split_dose_parts
from harness.services.note_plan.key_changes import (
    garbled_fact_detail,
    is_key_change_gap,
    reads_as_garbled,
)
from harness.services.note_plan.medication_status_guard import (
    NOT_AFTER_FORM,
    NOT_AFTER_TITLE,
    is_stopped_drug_gap,
    reviewed_sentence,
    stopped_drug_gaps,
)
from harness.services.note_plan.models import (
    CoverageGap,
    CoverageResultV1,
    CriticalFact,
    NotePlanV1,
)
from harness.services.note_plan.no_change_claims import is_no_change_claim, plan_changed_today
from harness.services.note_plan.normalise import canonical_number, canonical_unit, contains
from harness.services.note_plan.third_party import is_third_party_gap, third_party_out
from harness.services.note_plan.vital_limits import is_implausible_vital_gap

#: A sentence ends after ``.``/``!``/``?`` — never after a lone capital ("T. NEBICARD", TASK-1076),
#: a person's title, a list number at the start of a line (BUG-098: "1. Gum bleeding"), or a
#: clinician's mark of doubt (BUG-098: "thrombocytopenia, ? ITP").
_SENTENCE_SPLIT = re.compile(
    rf"(?<=[.!?])(?<!\b[A-Z]\.)(?<!^\d\.)(?<!^\d\d\.)(?<![\s,]\?){NOT_AFTER_TITLE}{NOT_AFTER_FORM}(\s+)",
    re.MULTILINE,
)
_CITATION = re.compile(r"\[(?P<body>[^\]]*)\]")
_SOURCE_LABEL = re.compile(r"(?<![\w-])[SAR]\d+(?![\w-])")
_LIST_MARKER = re.compile(r"^\s*(?:[-*•–—]+|\d+[.)])\s+")
_LIST_NUMBER = re.compile(r"^\s*\d+[.)]\s+")
#: A sentence split into its text, its trailing citation brackets and its final punctuation.
_CITED_TAIL = re.compile(
    r"^(?P<text>.*?)\s*(?P<cites>(?:\[[^\]]*\]\s*)*)(?P<tail>[.!?]*)\s*$", re.DOTALL
)
_CLAUSE_SPLIT = re.compile(r"(?<=\])\s*,\s*")
_WORD = re.compile(r"\d+(?:\.\d+)?|[a-z]+")
_NUMBER = re.compile(r"^\d")
_STOPWORDS = frozenset(
    "the and are was were for with from that this these those have has had been will would can not "
    "but his her she him they them their you your our its into onto over under also then than some "
    "any all per each other such very most more less which what when where who".split()
)
_HISTORY_TITLE = re.compile(r"\b(?:history|past|previous|prior)\b", re.IGNORECASE)
_CURRENT_TITLE = re.compile(
    r"\b(?:plan|consent|education|counsel\w*|exam\w*|vitals?|follow\w*|instructions?|orders?|"
    r"complaints?|investigations?|findings?)\b",
    re.IGNORECASE,
)
_DEMOGRAPHICS_TITLE = re.compile(
    r"\b(?:demographics?|identifiers?|identification|particulars)\b", re.IGNORECASE
)
_IDENTITY_TEXT = re.compile(
    r"\b(?:name[sd]?|age[sd]?|years?|yrs?|y/o|year-old|sex|gender|male|female|man|woman|boy|girl|"
    r"uhid|mrn|id|hospital (?:number|no)|registration|dob|date of birth|born|address|phone|contact|"
    r"occupation|employed|retired|marital|married|single|widow(?:ed|er)?|religion|education|language|"
    r"resid(?:es|ent|ing)|lives|referred|referral|accompanied|informant|"
    r"not (?:stated|supplied|discussed|mentioned|documented|recorded|provided|available))\b",
    re.IGNORECASE,
)
_ALREADY_HISTORY = re.compile(
    r"\b(?:earlier|previous|prior|clinic) record\b|\bpreviously\b", re.IGNORECASE
)
_ENTRY_HEADER = re.compile(r"^\s*(?P<date>\d{4}-\d{2}-\d{2})\s+·\s")
#: A day and month written the same way: "12.0-15.0" is a reference range, not a date (BUG-098).
_LINE_DATE = re.compile(r"\b\d{4}-\d{2}-\d{2}\b|(?<![\d/])\d{1,2}([/.-])\d{1,2}\1\d{2,4}\b")
#: The share of a sentence's content words a history line must carry for the sentence to restate it.
_HISTORY_COVERAGE = 0.75
_HISTORY_MIN_WORDS = 3


def _key(sentence: str) -> str:
    text = _CITATION.sub(" ", _LIST_MARKER.sub("", sentence)).lower()
    return re.sub(r"\s+", " ", text).strip().strip(".,;:!? ").strip()


#: TASK-1078 item 6 — words a restatement of the same clause varies in: person ("the patient
#: climbs" for "I climb"), a conjunction, an article. A lexicon of the post-pass, not a setting.
_REPEAT_FILLER = frozenset(
    "a an the and patient patients he she they his her their reports reported states stated "
    "says said".split()
)


def _repeat_key(sentence: str) -> str:
    """What makes two clauses the same statement: their words, inflection, person, articles and a
    conjunction aside ("climbing the stairs" = "the patient climbs the stairs"). Every other word
    and every number still counts — one that differs is a different statement."""
    return " ".join(
        _stem(word) for word in _WORD.findall(_key(sentence)) if word not in _REPEAT_FILLER
    )


def _labels(cites: str) -> list[str]:
    return [
        part.strip()
        for match in _CITATION.finditer(cites)
        for part in match.group("body").split(",")
        if part.strip()
    ]


def _with_labels(text: str, labels: Sequence[str], tail: str) -> str:
    # TASK-1078 item 6 — a merged citation keeps the stored cap (e2e r7 L3 B: eight labels).
    merged = list(dict.fromkeys(labels))[:_MAX_STORED_CITATION_LABELS]
    return f"{text} [{', '.join(merged)}]{tail}" if merged else f"{text}{tail}"


def _collapse_clauses(sentence: str) -> str:
    """ "X [S4 E1], X [S12 E1]" → "X [S4 E1, S12 E1]"; the sentence itself when nothing repeats."""
    parts = _CLAUSE_SPLIT.split(sentence)
    if len(parts) < 2:
        return sentence
    parsed = [_CITED_TAIL.match(part) for part in parts]
    if any(m is None or not m.group("cites") for m in parsed[:-1]):
        return sentence
    order: list[str] = []
    texts: dict[str, str] = {}
    labels: dict[str, list[str]] = {}
    for match in parsed:
        assert match is not None
        key = _repeat_key(match.group("text"))
        if key not in texts:
            order.append(key)
            texts[key] = match.group("text")
            labels[key] = []
        labels[key].extend(_labels(match.group("cites")))
    if len(order) == len(parts):
        return sentence
    last = parsed[-1]
    tail = last.group("tail") if last else ""
    return ", ".join(
        _with_labels(texts[key], labels[key], tail if index == len(order) - 1 else "")
        for index, key in enumerate(order)
    )


@dataclass
class _Sentence:
    text: str
    separator: str
    line: int


def _sentences(body: str) -> list[_Sentence]:
    out: list[_Sentence] = []
    for index, line in enumerate(body.split("\n")):
        pieces = _SENTENCE_SPLIT.split(line)
        for at in range(0, len(pieces), 2):
            text = pieces[at]
            if text.strip():
                separator = pieces[at + 1] if at + 1 < len(pieces) else ""
                out.append(_Sentence(text.strip(), separator, index))
    return out


def _names_a_group(text: str) -> bool:
    """BUG-098 — a line that only names a group ("Investigations:"), not a statement to cite."""
    return _CITATION.sub("", text).rstrip().endswith(":")


def _render(sentences: Sequence[_Sentence], line_count: int, emptied: Collection[int] = ()) -> str:
    """``sentences`` by line; a line in ``emptied`` left with nothing is not written at all."""
    lines: list[list[_Sentence]] = [[] for _ in range(line_count)]
    for sentence in sentences:
        lines[sentence.line].append(sentence)
    rendered: list[str] = []
    for index, kept in enumerate(lines):
        if not kept and index in emptied:
            continue
        if kept:
            rendered.append(
                "".join(
                    f"{s.text}{s.separator if at < len(kept) - 1 else ''}"
                    for at, s in enumerate(kept)
                ).rstrip()
            )
        elif not rendered or rendered[-1] != "":
            rendered.append("")
    return "\n".join(rendered).strip()


def _eligible(sentence: str) -> bool:
    return len(_key(sentence).split()) >= 2


def collapse_repeats(body: str) -> str:
    """``body`` with its verbatim repeats written once (see the module docstring, rule 1)."""
    if not body.strip():
        return body
    line_count = len(body.split("\n"))
    sentences = _sentences(body)
    changed = False
    for sentence in sentences:
        collapsed = _collapse_clauses(sentence.text)
        changed = changed or collapsed != sentence.text
        sentence.text = collapsed
    kept: list[_Sentence] = []
    first: dict[str, int] = {}
    for sentence in sentences:
        key = _repeat_key(sentence.text)
        if not _eligible(sentence.text) or key not in first:
            if _eligible(sentence.text):
                first[key] = len(kept)
            kept.append(sentence)
            continue
        changed = True
        holder = kept[first[key]]
        head = _CITED_TAIL.match(holder.text)
        extra = _CITED_TAIL.match(sentence.text)
        if head and extra:
            holder.text = _with_labels(
                head.group("text"),
                [*_labels(head.group("cites")), *_labels(extra.group("cites"))],
                head.group("tail"),
            )
    return _render(kept, line_count) if changed else body


def _tokens(text: str) -> list[str]:
    return [
        word
        # BUG-098 — a list number ("2. Gum bleeding") is not a number the sentence states.
        for word in _WORD.findall(_LIST_NUMBER.sub("", _CITATION.sub(" ", text)).lower())
        if _NUMBER.match(word) or (len(word) >= 3 and word not in _STOPWORDS)
    ]


@dataclass(frozen=True)
class _HistoryLine:
    tokens: frozenset[str]
    date: str | None


def _history_lines(plan: NotePlanV1) -> list[_HistoryLine]:
    lines: list[_HistoryLine] = []
    for block in plan.blocks:
        if block.role != "pre_summary" or not block.label.lower().startswith("history"):
            continue
        header: str | None = None
        for line in block.content.splitlines():
            if match := _ENTRY_HEADER.match(line):
                header = match.group("date")
                continue
            tokens = _tokens(line)
            if len(tokens) < 2:
                continue
            in_line = _LINE_DATE.search(line)
            lines.append(
                _HistoryLine(frozenset(tokens), header or (in_line.group(0) if in_line else None))
            )
    return lines


def _restated_history(sentence: str, history: Sequence[_HistoryLine]) -> _HistoryLine | None:
    tokens = _tokens(sentence)
    if len(tokens) < _HISTORY_MIN_WORDS:
        return None
    numbers = [token for token in tokens if _NUMBER.match(token)]
    matches = [
        line
        for line in history
        if all(number in line.tokens for number in numbers)
        and sum(token in line.tokens for token in tokens) / len(tokens) >= _HISTORY_COVERAGE
    ]
    if not matches:
        return None
    return _largest_share(tokens, matches)


def _largest_share(tokens: Sequence[str], lines: Sequence[_HistoryLine]) -> _HistoryLine:
    """TASK-1119 AC-5 — the dated line that carries most of the sentence (a line of the record the
    sentence was copied from beats another record's line sharing its words); two dates tied give
    the line no date, since a wrong date is worse than none. An undated line only when none is dated.
    """
    dated = [line for line in lines if line.date]
    if not dated:
        return lines[0]

    def share(line: _HistoryLine) -> float:
        return sum(token in line.tokens for token in tokens) / len(tokens)

    top = max(share(line) for line in dated)
    best = [line for line in dated if share(line) == top]
    if len({line.date for line in best}) > 1:
        return _HistoryLine(best[0].tokens, None)
    return best[0]


def _label_history(
    body: str,
    history: Sequence[_HistoryLine],
    entries: Sequence[_Entry] = (),
    spoken: _Vocab | None = None,
    spoken_lines: Sequence[_SpokenLine] = (),
) -> str:
    """Rule 3: an uncited sentence restating a history line (TASK-1076: or one earlier record's
    entry as a whole) is labelled ``Earlier record (<date>): …``; a sentence the transcript states
    is this consultation's and is left alone."""
    if (not history and not entries) or not body.strip():
        return body
    line_count = len(body.split("\n"))
    sentences = _sentences(body)
    changed = False
    for sentence in sentences:
        if _SOURCE_LABEL.search(
            " ".join(m.group("body") for m in _CITATION.finditer(sentence.text))
        ):
            tailed = _with_record_tail(sentence.text, history, entries, spoken)
            changed = changed or tailed != sentence.text
            sentence.text = tailed
            continue
        if _PLACEHOLDER_TEXT.match(sentence.text) or _names_a_group(sentence.text):
            continue
        if _ALREADY_HISTORY.search(sentence.text):
            # TASK-1092 lane NOTE F13 — "previously" is not a record's label.
            reported = _previously_reported(sentence.text, entries, spoken_lines)
            if reported is None:
                continue
            sentence.text = _with_lead(sentence.text, f"Earlier record ({reported}): ")
            changed = True
            continue
        # TASK-1079 L1 — a target ("Target BP 130/80") is what is intended, never a record's reading.
        if _TARGET_WORDING.search(sentence.text):
            continue
        tokens = _tokens(_normalise(sentence.text))
        if spoken is not None and len(tokens) >= _HISTORY_MIN_WORDS and spoken.covers(tokens):
            continue
        line = _restated_history(sentence.text, history)
        date: str | None
        if line is not None:
            date = line.date
        else:
            holder = _covering_entry(tokens, entries)
            if holder is None:
                holder = _framed_record(tokens, entries, spoken)
            if holder is None:
                continue
            date = holder.date
        marker = _LIST_MARKER.match(sentence.text)
        lead = marker.group(0) if marker else ""
        rest = sentence.text[len(lead) :]
        sentence.text = f"{lead}Earlier record{f' ({date})' if date else ''}: {rest}"
        changed = True
    return _render(sentences, line_count) if changed else body


#: TASK-1092 w4a F13 — words a restatement of a clinic record frames it with ("History of
#: hypertension was noted, and the patient stopped taking amlodipine …"): they say THAT it is on
#: record, not what. A lexicon of the post-pass, not a setting.
_RECORD_FRAMING = frozenset({"history", "noted", "taking"})


def _framed_record(
    tokens: Sequence[str], entries: Sequence[_Entry], spoken: _Vocab | None
) -> _Entry | None:
    """TASK-1092 w4a F13 (e2e r19 whole regenerate, Treatment History): "History of hypertension was
    noted, and the patient stopped taking amlodipine 5 mg once daily in 2026." is the 2025-11-14 case
    sheet ("Known hypertension, currently on amlodipine 5 mg once daily (stopped by patient in
    2026)"), but its framing words kept it under three quarters of the record's words, so it stayed
    unlabelled where v1 had the label. Read without them, the earlier record that carries it — never
    one the transcript states too."""
    framed = [token for token in tokens if token not in _RECORD_FRAMING]
    if len(framed) == len(tokens) or (spoken is not None and spoken.covers(framed)):
        return None
    return _covering_entry(framed, entries)


#: A label naming a record ("Earlier record", "clinic record"): the sentence is labelled already.
_RECORD_NAMED = re.compile(r"\b(?:earlier|previous|prior|clinic) record\b", re.IGNORECASE)
_PREVIOUSLY_MIN_WORDS = 2


def _previously_reported(
    text: str, entries: Sequence[_Entry], spoken_lines: Sequence[_SpokenLine]
) -> str | None:
    """TASK-1092 lane NOTE F13 (e2e r17 rerun, encounter 1's History of Illness): "Occasional
    palpitations reported previously." is the 2025-11-14 case sheet's "ocassional palpitations", yet
    it stayed unlabelled: "previously" read as a record label. An uncited sentence that says
    "previously" without naming a record, whose every content word (two at least) one dated clinic
    record states and no transcript line states, is that record's: the date of the latest such
    record. Line by line, not the transcript's whole vocabulary: "palpitations, no" and "only
    occasionally at weddings" are two lines, neither of which states occasional palpitations.
    """
    if _RECORD_NAMED.search(text) or _CITATION.search(text) or not entries:
        return None
    tokens = [
        token
        for token in _tokens(_normalise(_ANY_BRACKET.sub(" ", text)))
        if _NUMBER.match(token) or _content_word(token)
    ]
    if len(tokens) < _PREVIOUSLY_MIN_WORDS:
        return None
    if any(line.vocab.covers(tokens) for line in spoken_lines):
        return None
    dates = sorted(
        (
            entry.date
            for entry in entries
            if entry.date and all(_Vocab(entry.tokens).has(token) for token in tokens)
        ),
        reverse=True,
    )
    return dates[0] if dates else None


def _with_record_tail(
    sentence: str,
    history: Sequence[_HistoryLine],
    entries: Sequence[_Entry],
    spoken: _Vocab | None,
) -> str:
    """TASK-1076 item 1 — "Chest tightness [S2 E1], history of hypertension …, S/p TT-Papillary
    thyroid carcinoma." (e2e r5 L2 enc 1): the uncited clauses after a sentence's last citation,
    when earlier records carry them and the transcript does not, are their own sentence,
    ``Earlier record (<dates>): …``."""
    if not entries:
        return sentence
    runs = list(_CITATION.finditer(sentence))
    labelled = [m for m in runs if _SOURCE_LABEL.search(m.group("body"))]
    if not labelled:
        return sentence
    end = labelled[-1].end()
    tail = sentence[end:]
    body = tail.lstrip(" ,;")
    if not body or _CITATION.search(body) or _ALREADY_HISTORY.search(body):
        return sentence
    tokens = _tokens(_normalise(body))
    if len(tokens) < _HISTORY_MIN_WORDS or (spoken is not None and spoken.covers(tokens)):
        return sentence
    every = _Vocab(token for entry in entries for token in entry.tokens)
    if not every.covers(tokens):
        return sentence
    dates: list[str] = []
    for part in re.split(r",\s+", body):
        part_tokens = _tokens(_normalise(part))
        holder = _covering_entry(part_tokens, entries) if len(part_tokens) >= 2 else None
        if holder is not None and holder.date and holder.date not in dates:
            dates.append(holder.date)
    dated = f" ({', '.join(sorted(dates, reverse=True))})" if dates else ""
    head = sentence[:end].rstrip()
    return f"{head}. Earlier record{dated}: {body[0].upper()}{body[1:]}"


def _without_repeated_non_identity(body: str, others: set[str]) -> str:
    line_count = len(body.split("\n"))
    sentences = _sentences(body)
    kept = [
        s
        for s in sentences
        if _IDENTITY_TEXT.search(s.text) or not _eligible(s.text) or _key(s.text) not in others
    ]
    return body if len(kept) == len(sentences) else _render(kept, line_count)


# --- TASK-1075 ------------------------------------------------------------------------------------

_EXAM_TITLE = re.compile(r"\b(?:exam\w*|vitals?)\b", re.IGNORECASE)
_TRANSCRIPT_LABEL = re.compile(r"(?<![\w-])[SA]\d+(?![\w-])")


@dataclass(frozen=True)
class _Entry:
    """One earlier record: a dated clinic entry of a history block, or a history results block."""

    date: str | None
    text: str  # normalised, labels stripped
    tokens: frozenset[str]


def _history_entries(plan: NotePlanV1) -> list[_Entry]:
    entries: list[_Entry] = []
    for block in plan.blocks:
        if not block.label.lower().startswith("history") or block.role not in (
            "pre_summary",
            "results",
        ):
            continue
        groups: list[tuple[str | None, list[str]]] = [(None, [])]
        for line in block.content.splitlines():
            if match := _ENTRY_HEADER.match(line):
                groups.append((match.group("date"), []))
                continue
            groups[-1][1].append(_strip_lead_label(line))
        for date, lines in groups:
            text = "\n".join(lines)
            if not text.strip():
                continue
            if date is None and block.role == "results":
                found = _LINE_DATE.search(text)
                date = found.group(0) if found else None
            entries.append(_Entry(date, _normalise(text), frozenset(_tokens(text))))
    return entries


def _transcript_corpus(plan: NotePlanV1) -> tuple[str, frozenset[str]]:
    lines = [
        _strip_lead_label(line)
        for block in plan.blocks
        if block.role in ("encounter_transcript", "attachment_transcript")
        for line in block.content.splitlines()
    ]
    text = "\n".join(lines)
    return _normalise(text), frozenset(_tokens(text))


def _value_in(text: str, value: str) -> bool:
    return re.search(rf"(?<![\d./]){re.escape(value)}(?![\d/]|\.\d)", text) is not None


def _covers(tokens: Sequence[str], carried: frozenset[str]) -> bool:
    numbers = [token for token in tokens if _NUMBER.match(token)]
    return all(number in carried for number in numbers) and (
        sum(token in carried for token in tokens) / len(tokens) >= _HISTORY_COVERAGE
    )


def _record_states_reading(entry: _Entry, vital: str, value: str) -> bool:
    """TASK-1119 AC-4 — the record states this vital at this value, never only the bare number
    ("RR 16" is not the sixteen of "seen for 16 minutes", "HR 82" not "fasting sugar 82")."""
    return value in _dated_vital_readings(entry.text).get(vital, ())


def _earlier_exam_dates(
    sentence: str, entries: Sequence[_Entry], spoken: tuple[str, frozenset[str]]
) -> list[str | None] | None:
    """The dates of the earlier records the sentence restates, or ``None`` when it is not one."""
    text = _normalise(_ANY_BRACKET.sub(" ", sentence))
    matched: list[_Entry] = []
    readings = _dated_vital_readings(text)
    for vital, values in readings.items():
        for value in values:
            if _value_in(spoken[0], value):
                continue
            holder = next((e for e in entries if _record_states_reading(e, vital, value)), None)
            if holder is None:
                # TASK-1119 AC-4 — a set no record states as a whole is no record's.
                return None
            if holder not in matched:
                matched.append(holder)
    if not matched:
        tokens = _tokens(sentence)
        if len(tokens) < _HISTORY_MIN_WORDS or _covers(tokens, spoken[1]):
            return None
        holder = _largest_share_entry(
            tokens, [entry for entry in entries if _covers(tokens, entry.tokens)]
        )
        if holder is None:
            return None
        matched.append(holder)
    return [entry.date for entry in matched]


def _label_earlier_exam(
    body: str,
    entries: Sequence[_Entry],
    spoken: tuple[str, frozenset[str]],
    current: Collection[str] = frozenset(),
) -> str:
    if not entries or not body.strip():
        return body
    line_count = len(body.split("\n"))
    sentences = _sentences(body)
    changed = False
    for sentence in sentences:
        cites = " ".join(m.group("body") for m in _CITATION.finditer(sentence.text))
        if _TRANSCRIPT_LABEL.search(cites) or _ALREADY_HISTORY.search(sentence.text):
            continue
        # TASK-1119 AC-2 — a sentence citing this visit's results is this visit's.
        if _cited_result_labels(sentence.text) & set(current):
            continue
        dates = _earlier_exam_dates(sentence.text, entries, spoken)
        if dates is None:
            continue
        known = sorted({date for date in dates if date}, reverse=True)
        marker = _LIST_MARKER.match(sentence.text)
        lead = marker.group(0) if marker else ""
        rest = sentence.text[len(lead) :]
        dated = f" ({', '.join(known)})" if known else ""
        sentence.text = f"{lead}Earlier record{dated}: {rest}"
        changed = True
    return _render(sentences, line_count) if changed else body


def _history_result_dates(plan: NotePlanV1) -> dict[str, str | None]:
    """TASK-1078 item 2 — each label of a history results block, with the date its row carries."""
    dates: dict[str, str | None] = {}
    for block in plan.blocks:
        if block.role != "results" or not block.label.lower().startswith("history"):
            continue
        for row in block.content.splitlines():
            if m := re.match(r"^\s*\[(?P<label>R\d+)\]", row):
                found = _LINE_DATE.search(row)
                dates[m.group("label")] = found.group(0) if found else None
    return dates


def _split_earlier_results(
    body: str, results: Mapping[str, str | None], spoken: tuple[str, frozenset[str]]
) -> str:
    """TASK-1078 item 2 — in this visit's examination, a sentence that cites the transcript AND
    clinic readings of the history results block ("BP 150/95 mmHg [S8 E1], HR 74 bpm [R1], …", e2e
    r7 L1) keeps today's readings and writes the clinic's as their own sentence, ``Earlier record
    (<date>): HR 74 bpm [R1], …`` — a reading the transcript also states stays today's."""
    if not results or not body.strip():
        return body
    line_count = len(body.split("\n"))
    sentences = _sentences(body)
    changed = False
    for sentence in sentences:
        if EARLIER_RECORD_LEAD.match(sentence.text) or _ALREADY_HISTORY.search(sentence.text):
            continue
        today: list[str] = []
        earlier: list[str] = []
        dates: list[str] = []
        tail = ""
        for text, run, labels in _clauses(sentence.text):
            part = _CLAUSE_LEAD.sub("", text).strip()
            if not run:
                tail = part
                continue
            values = re.findall(r"(?<![\w.])\d+(?:\.\d+)?(?:/\d+)?", part)
            if (
                labels
                and all(label in results for label in labels)
                and values
                and not any(_value_in(spoken[0], value) for value in values)
            ):
                earlier.append(f"{part} {run}")
                dates.extend(d for label in labels if (d := results[label]) and d not in dates)
            else:
                today.append(f"{part} {run}" if part else run)
        if not earlier or not today or (tail and re.search(r"\w", tail)):
            continue
        dated = f" ({', '.join(sorted(dates, reverse=True))})" if dates else ""
        stop = tail if tail else "."
        sentence.text = (
            f"{', '.join(today)}{stop} Earlier record{dated}: {', '.join(earlier)}{stop}"
        )
        changed = True
    return _render(sentences, line_count) if changed else body


#: A run of citation brackets (``[S5] [S13]`` / ``[S5], [S13]``), each naming a source label.
_CITATION_RUN = re.compile(r"(?:\[[^\]]*\][\s,;]*)*\[[^\]]*\]")
#: Where a sentence ends inside a clause: not after a lone capital ("T. NEBICARD").
_CLAUSE_SENTENCE_END = re.compile(rf"(?<=[a-z0-9)%\]])[.!?]{NOT_AFTER_TITLE}\s+")
_CLAUSE_LEAD = re.compile(r"^[\s,;]*(?:and\s+)?", re.IGNORECASE)
#: TASK-1078 V-2 — the full stop a clause opens with: the end of the sentence before it.
_CLAUSE_OPEN_STOP = re.compile(r"^\s*[.!?]+")


def _clauses(line: str) -> list[tuple[str, str, list[str]]]:
    """``line`` cut after each citation run: ``(text, run, labels)``; the last has no run."""
    out: list[tuple[str, str, list[str]]] = []
    start = 0
    for match in _CITATION_RUN.finditer(line):
        labels = [label for body in _CITATION.findall(match.group(0)) for label in _labels_in(body)]
        if not labels:
            continue
        out.append((line[start : match.start()], match.group(0), labels))
        start = match.end()
    out.append((line[start:], "", []))
    return out


def _own_sentence(text: str) -> str:
    """The last sentence of a clause's ``text`` (the one its citation closes); ``text`` when it
    has one sentence or nothing is left after the last stop."""
    opening = _CLAUSE_OPEN_STOP.match(text)
    core = text[len(opening.group(0)) if opening else 0 :].rstrip()
    core = re.sub(r"(?<![A-Z])[.!?]+$", "", core)
    ends = list(_CLAUSE_SENTENCE_END.finditer(core))
    own = core[ends[-1].end() :] if ends else core
    return own if re.search(r"\w", own) else text


#: R20-6 — the share of a sentence's content words its supporting line(s) must state.
_RECITE_SHARE = 0.5
_RECITE_MAX_LINES = 2


def _recited_own_sentence(
    text: str,
    own: str,
    run: str,
    support: str,
    spoken_lines: Sequence[_SpokenLine],
    entries: Sequence[_Entry],
) -> str | None:
    """TASK-1092 w6a R20-6 (e2e r20 encounter 1, Presenting Complaints): "… resolves with sitting
    down. Occasional breathlessness at night [S51 E1]." — S51 is the stairs advice; S31 / S35 state
    the breathlessness. The sentence a citation closes, sharing no content word (and no number) with
    the cited lines, is re-cited to the transcript lines that state at least half of its content
    words (the best one or two); the sentences before it keep the original citation only when it
    states half of their words, else they stand uncited as the model left them. ``None`` when the
    citation shares a word with its sentence, or no line states it."""
    if own == text or not own.strip() or _ALREADY_HISTORY.search(own):
        return None
    bare_own = _normalise(_ANY_BRACKET.sub(" ", _LEADS.sub(" ", own)))
    # A dosed drug's citation is the dose rules' (a garbled name continued today, a record's dose),
    # and a sentence an earlier record carries is that record's.
    if _dosed_drugs(bare_own):
        return None
    tokens = _tokens(bare_own)
    if _covering_entry(tokens, entries) is not None:
        return None
    words = [t for t in tokens if not _NUMBER.match(t) and _content_word(t)]
    numbers = [t for t in tokens if _NUMBER.match(t)]
    if len(words) < 2:
        return None
    vocab = _Vocab(_tokens(support))
    if any(vocab.has(w) for w in words) or any(n in vocab.words for n in numbers):
        return None
    # Re-cited within the encounter it cited: moving a statement to another encounter is the
    # earlier-encounter rules' (``_recited_earlier_encounter``), on their own evidence.
    seqs = {int(m.group(1)) for m in re.finditer(r"\bE(\d+)\b", run)}
    scored = [
        (sum(line.vocab.has(w) for w in words), line)
        for line in spoken_lines
        if all(n in line.vocab.words for n in numbers) and (not seqs or line.seq in seqs)
    ]
    best = max((score for score, _ in scored), default=0)
    if best < max(1, _RECITE_SHARE * len(words)):
        return None
    labels = list(dict.fromkeys(line.label for score, line in scored if score == best))
    if len(labels) > _RECITE_MAX_LINES:
        return None
    at = text.rfind(own)
    preceding, mine = (text[:at], text[at:]) if at > 0 else ("", text)
    kept = ""
    if preceding.strip():
        before = _normalise(_ANY_BRACKET.sub(" ", preceding))
        before_words = [t for t in _tokens(before) if not _NUMBER.match(t) and _content_word(t)]
        if before_words and sum(vocab.has(w) for w in before_words) >= _RECITE_SHARE * len(
            before_words
        ):
            stop = re.search(r"\s*[.!?]?\s*$", preceding)
            assert stop is not None  # noqa: S101 — the pattern always matches
            core = preceding[: stop.start()]
            gap = preceding[stop.start() :]
            kept = f"{core} {run.strip()}{gap}"
        else:
            kept = preceding
    return f"{kept}{mine.rstrip()} [{', '.join(labels)}]"


def _cites_support(clause: str, support: str) -> bool:
    """:func:`_supported_citations`' test: the (normalised) ``clause`` names a dosed drug its cited
    lines name, or one of its content words or numbers is theirs."""
    drugs = _dosed_drugs(clause)
    if drugs and not any(contains(support, drug) for drug in drugs):
        return False
    tokens = _tokens(clause)
    vocab = _Vocab(_tokens(support))
    words = [t for t in tokens if not _NUMBER.match(t) and _content_word(t)]
    numbers = [t for t in tokens if _NUMBER.match(t)]
    unstated = [n for n in numbers if n not in vocab.words]
    # Round 11 a — a bare value ("BP 138/88") has no content word to agree on: it is supported only
    # when the lines state one of its numbers (e2e r11 v1/v3: the clinic's 138/88 cited [S7 E1]).
    return not (
        (words or numbers)
        and not any(vocab.has(w) for w in words)
        and len(unstated) == len(numbers)
    )


#: Round 17 F3 — a line that keeps a medicine going: "Continue the aspirin and the … as before".
_CONTINUED = re.compile(
    r"\bcontinu\w*|\bas before\b|\bkeep (?:on )?taking\b|\bsame (?:dose|tablets?|medicines?)\b"
)


def _continued_today(
    cited: Collection[str],
    numbers: Sequence[str],
    words: Sequence[str],
    spoken_lines: Sequence[_SpokenLine],
) -> list[str] | None:
    """Round 17 F3 (e2e r16 section-regenerated plan: "Earlier record (2026-06-20): Atorvastatin
    10 mg at night" — the doctor said "Continue the aspirin and the at a vastet in as before" [S76
    E2]). A clause citing a line of the CURRENT encounter that continues medicines, whose every
    number a line of that encounter states, is today's: the labels to add for its numbers (none when
    its cited lines state them), else ``None``. An earlier encounter's line never makes it today's,
    and a dose today's lines never state (a dose changed today) stays the record's."""
    seqs = [line.seq for line in spoken_lines if line.seq is not None]
    if not seqs:
        return None
    last = max(seqs)
    today = [line for line in spoken_lines if line.seq == last]
    cited_today = [line for line in today if line.label.split()[0] in cited]
    if not numbers or not any(_CONTINUED.search(line.text) for line in cited_today):
        return None
    extras: list[str] = []
    for number in numbers:
        if any(number in line.vocab.words for line in cited_today):
            continue
        extra = _line_stating([number], words, today, cited)
        if extra is None:
            return None
        if extra not in extras:
            extras.append(extra)
    return extras


#: TASK-1092 w4a F3 — a sentence's dated record / encounter label, as the post-pass writes it.
_DATED_SENTENCE_LEAD = re.compile(
    r"^(?P<marker>\s*(?:[-*•–—]+\s*)?)(?:earlier record|from the clinic record|encounter \d+)"
    r"\s*(?:\([^)]*\))?\s*:\s*",
    re.IGNORECASE,
)


def _continued_today_unlabelled(
    body: str,
    spoken_lines: Sequence[_SpokenLine],
    clinician: Collection[str],
    today: Mapping[str, _TodayChange],
) -> str:
    """TASK-1092 w4a F3 (e2e r19 whole regenerate, Plan of Care – Current): "Earlier record
    (2026-06-20): Atorvastatin 10 mg at night continued." — the doctor said "Continue the aspirin
    and the atorvastatin as before" [S68 E2], with no dose on that line, so the round-17 rule (which
    reads a CITED continue line and its numbers) never ran. A sentence saying a dosed drug is
    continued, that the current encounter's own clinician line continues by name ("continue … the
    atorvastatin as before", not a question) and did not change or start today, is this visit's: it
    loses its earlier-record / encounter label and cites that line first (and today's line stating
    its dose, when one does)."""
    seqs = [line.seq for line in spoken_lines if line.seq is not None]
    if not seqs or not body.strip():
        return body
    last = max(seqs)
    today_lines = [line for line in spoken_lines if line.seq == last]
    continuing = [
        line
        for line in today_lines
        if _CONTINUED.search(line.text)
        and not line.text.rstrip().endswith("?")
        and (not clinician or line.label.split()[0] in clinician)
    ]
    if not continuing:
        return body
    line_count = len(body.split("\n"))
    sentences = _sentences(body)
    changed = False
    for sentence in sentences:
        lead = _DATED_SENTENCE_LEAD.match(sentence.text)
        rest = sentence.text[lead.end() :] if lead else sentence.text
        plain = _normalise(_ANY_BRACKET.sub(" ", rest))
        if not _CONTINUED.search(plain):
            continue
        drugs = _dosed_drugs(plain)
        if not drugs or any(drug in today for drug in drugs):
            continue
        line = next((ln for ln in continuing if all(ln.vocab.has(d) for d in drugs)), None)
        if line is None:
            continue
        cited = _labels(rest)
        # Unlabelled and already citing a line of today: today's already, cited as written.
        if lead is None and any(label.endswith(f" E{last}") for label in cited):
            continue
        labels = [line.label, *cited]
        tokens = _tokens(plain)
        numbers = [t for t in tokens if _NUMBER.match(t)]
        if numbers and not all(n in line.vocab.words for n in numbers):
            words = [t for t in tokens if not _NUMBER.match(t) and _content_word(t)]
            extra = _line_stating(numbers, words, today_lines, {lb.split()[0] for lb in labels})
            if extra is not None:
                labels.insert(1, extra)
        core = re.sub(r"\s+", " ", _ANY_BRACKET.sub(" ", rest)).strip()
        stop = re.search(r"[.!?]+$", core)
        core = core[: stop.start()].rstrip() if stop else core
        marker = lead.group("marker") if lead else ""
        merged = list(dict.fromkeys(labels))[:_MAX_STORED_CITATION_LABELS]
        sentence.text = f"{marker}{core[:1].upper()}{core[1:]} [{', '.join(merged)}]" + (
            stop.group(0) if stop else "."
        )
        changed = True
    return _render(sentences, line_count) if changed else body


#: TASK-1092 w5a N-R19-2 — the fewest words a statement needs before a line can be said to state it.
_CONSULTATION_MIN_TOKENS = 2
_PART_STOP = re.compile(r"\s*;\s*")


def _line_stating_statement(text: str, spoken_lines: Sequence[_SpokenLine]) -> _SpokenLine | None:
    """TASK-1092 w5a N-R19-2 — the transcript line of this consultation (the latest first) that
    states ``text``: it names every dosed drug of ``text`` and holds every number and three quarters
    of its words. ``None`` when no line does."""
    plain = _normalise(_CITATION.sub(" ", text))
    tokens = _restating_tokens(plain)
    if len(tokens) < _CONSULTATION_MIN_TOKENS:
        return None
    drugs = _dosed_drugs(plain)
    for line in reversed(spoken_lines):
        if all(contains(line.text, drug) for drug in drugs) and line.vocab.covers(tokens):
            return line
    return None


def _lines_stating_part(part: str, spoken_lines: Sequence[_SpokenLine]) -> list[_SpokenLine] | None:
    """The lines that state one ``;``-part of a MEDICINE statement (one naming a dosed drug) — each
    dosed drug's own item read alone ("Atorvastatin ten milligrams at night, and Aspirin 75mg after
    breakfast" is S16 E1 and S74 E2) — or ``None`` when any of it is no consultation line's, or the
    part names no dosed drug."""
    plain = _normalise(_CITATION.sub(" ", part))
    if not _dosed_drugs(plain):
        # A medicine statement only: a clinic sheet's allergy or result the transcript repeats keeps
        # its record label (round 11 follow-up; TASK-1078 round 10 #2).
        return None
    items = [item for item in _DRUG_PART_BREAK.split(plain) if item.strip()]
    if len(items) < 2 or not all(_dosed_drugs(item) for item in items):
        items = [plain]
    lines: list[_SpokenLine] = []
    for item in items:
        line = _line_stating_statement(item, spoken_lines)
        if line is None:
            return None
        lines.append(line)
    return lines


def _consultation_statements_not_records(
    body: str, spoken_lines: Sequence[_SpokenLine], times: Mapping[int, str | None]
) -> str:
    """TASK-1092 w5a N-R19-2, F3 (e2e r19 rerun): "Earlier record (2025-11-14): Take Aspirin 75mg
    once daily after food." — aspirin was STARTED at encounter 1 (S33 E1) — and "Earlier record
    (2026-06-20): Atorvastatin ten milligrams at night, and Aspirin 75mg after breakfast [S74 E2];
    Type 2 diabetes on metformin 500 mg BD; Advised diet control.": a medicine statement a
    transcript line of THIS consultation states (any encounter) is never an earlier record's,
    whatever labelled it.
    Each ``;``-part of an earlier-record sentence is read alone: a part a consultation line states
    leaves the label — cited to that line, under "Encounter N (…):" when only an earlier encounter
    of this consultation states it — and is written before the record's own parts, which keep the
    label. A sentence no part of which a consultation line states is left as written."""
    if not body.strip() or not spoken_lines or "earlier record" not in body.lower():
        return body
    last = max((line.seq or 0 for line in spoken_lines), default=0)
    line_count = len(body.split("\n"))
    sentences = _sentences(body)
    out: list[_Sentence] = []
    changed = False
    for sentence in sentences:
        m = _RECORD_LABEL_PARTS.match(sentence.text)
        if m is None:
            out.append(sentence)
            continue
        rest = sentence.text[m.end() :]
        stop_m = re.search(r"[.!?]+$", rest.rstrip())
        stop = stop_m.group(0) if stop_m else "."
        rest = rest.rstrip()[: stop_m.start()] if stop_m else rest.rstrip()
        parts = [part for part in _PART_STOP.split(rest) if part.strip()]
        ours: list[tuple[str, list[_SpokenLine]]] = []
        record: list[str] = []
        for part in parts:
            stated = _lines_stating_part(part, spoken_lines)
            if stated is None:
                record.append(part)
            else:
                ours.append((part, stated))
        if not ours:
            out.append(sentence)
            continue
        changed = True
        marker = m.group("marker")
        written: list[str] = []
        for part, stated in ours:
            seqs = [line.seq for line in stated if line.seq is not None]
            earlier = len(seqs) == len(stated) and last >= 2 and max(seqs) < last
            lead = _encounter_lead(max(seqs), times) if earlier else ""
            core = re.sub(r"\s+", " ", _CITATION.sub(" ", part)).strip(" ,;")
            core = re.sub(r"\s+([,;:])", r"\1", core)
            labels = [*_labels(part), *(line.label for line in stated)]
            merged = list(dict.fromkeys(labels))[:_MAX_STORED_CITATION_LABELS]
            text = f"{lead}{_capitalised(core)} [{', '.join(merged)}]{stop}"
            written.append(text)
        if record:
            label = m.group(0)[len(marker) :]
            written.append(f"{label}{'; '.join(p.strip() for p in record)}{stop}")
        for at, text in enumerate(written):
            out.append(
                _Sentence(
                    f"{marker}{text}" if at == 0 and marker else text,
                    " " if at < len(written) - 1 else sentence.separator,
                    sentence.line,
                )
            )
    return _render(out, line_count) if changed else body


def _supported_citations(
    body: str,
    plan: NotePlanV1,
    entries: Sequence[_Entry],
    texts: Mapping[str, list[str]],
    spoken_lines: Sequence[_SpokenLine] = (),
    flag: Callable[[str], None] | None = None,
    inference: bool = False,
) -> str:
    """Rule 5 (TASK-1075 item 3, generalised by TASK-1076 item 2): a cited clause is stated by the
    lines it cites.

    * A clause naming a dosed drug none of its cited lines names, or one none of whose content
      words (and none of whose numbers) its cited lines state, loses that citation: it is the
      clinic record's when one earlier record carries it (``Earlier record (<date>): …``,
      its own sentence), cites the transcript line that states it when one does, and is otherwise
      left uncited and flagged — save in a section of reasoning (assessment, diagnosis, plan),
      whose citation names the evidence for a conclusion rather than its words, where it stays.
    * A clause its lines support save for a number gains the transcript line that states that
      number with the clause's drug or word ("increased from 500 mg" → the 500 mg line)."""
    if not body.strip():
        return body
    rendered: list[str] = []
    changed = False
    for line in body.split("\n"):
        current = ""
        for text, run, labels in _clauses(line):
            if not run:
                current += text
                continue
            cited = [label for label in _expand(labels, plan, texts) if label in texts]
            if not cited:
                current += text + run
                continue
            clause = _normalise(_ANY_BRACKET.sub(" ", text))
            support = _normalise(
                "\n".join(_strip_lead_label(row) for label in cited for row in texts[label])
            )
            # Round 10 #2 — a citation its own sentence is stated by stays: the uncited sentences
            # before it in the clause (a record, an earlier encounter's fact) are not what it
            # cites, and a record / encounter label is not what the sentence states (e2e r10 v1:
            # "… amlodipine 5 mg once daily. Encounter 1 (…): Patient had chest tightness …
            # [S2 E1]" lost its citation to the record's drug).
            own = _own_sentence(text)
            # TASK-1092 w6a R20-6 — the sentence a citation closes shares no word with its lines.
            recited = _recited_own_sentence(text, own, run, support, spoken_lines, entries)
            if recited is not None:
                current += recited
                changed = True
                continue
            if (
                own != text
                and not _cites_support(clause, support)
                and _cites_support(_normalise(_ANY_BRACKET.sub(" ", _LEADS.sub(" ", own))), support)
            ):
                current += text + run
                continue
            drugs = _dosed_drugs(clause)
            missing = [drug for drug in drugs if not contains(support, drug)]
            tokens = _tokens(clause)
            vocab = _Vocab(_tokens(support))
            words = [t for t in tokens if not _NUMBER.match(t) and _content_word(t)]
            numbers = [t for t in tokens if _NUMBER.match(t)]
            unstated_numbers = [n for n in numbers if n not in vocab.words]
            if drugs and len(missing) == len(drugs):
                holders = [
                    entry
                    for entry in entries
                    if all(contains(entry.text, drug) for drug in missing)
                ]
                stated_by: str | None = None
                # Round 17 F3 — the current encounter's "continue … as before" (its drug name
                # garbled by the ASR) continues a recorded medicine today: with every number
                # stated by today's lines, the clause is this visit's and keeps its citation.
                if (
                    holders
                    and (extras := _continued_today(cited, numbers, words, spoken_lines))
                    is not None
                ):
                    for number_line in extras:
                        run = _with_label(run, number_line)
                        changed = True
                    current += text + run
                    continue
            elif (
                words
                and not any(vocab.has(w) for w in words)
                and (not numbers or len(unstated_numbers) == len(numbers))
            ):
                stated_by = next(
                    (spoken.label for spoken in spoken_lines if spoken.vocab.covers(tokens)), None
                )
                holder = None if stated_by else _covering_entry(tokens, entries)
                holders = [holder] if holder is not None else []
                if inference and stated_by is None and not holders:
                    current += text + run
                    continue
            else:
                if unstated_numbers:
                    extra = _line_stating(unstated_numbers, [*drugs, *words], spoken_lines, cited)
                    if extra is not None:
                        run = _with_label(run, extra)
                        changed = True
                current += text + run
                continue
            changed = True
            if stated_by is not None:
                current += text + f"[{stated_by}]"
                continue
            if not holders:
                current += text.rstrip()
                if flag is not None:
                    flag(
                        f"The citation {', '.join(labels)} was removed from "
                        f'"{_ANY_BRACKET.sub(" ", text).strip(" ,;.")}": those lines do not state it.'
                    )
                continue
            # TASK-1078 V-2 — the clause's own sentence is labelled: a full stop the clause opens
            # with ends the sentence before it, and one it closes with (its citation written after
            # the stop, "… 0-0-1. [S6 E1]") ends this one. Labelling the text after that stop wrote
            # "From the clinic record (2025-06-20):." with nothing after it, or glued the label onto
            # the NEXT sentence — today's metformin change.
            opening = _CLAUSE_OPEN_STOP.match(text)
            lead_stop = opening.group(0) if opening else ""
            core = text[len(lead_stop) :].rstrip()
            closing = re.search(r"(?<![A-Z])[.!?]+$", core)
            stop = closing.group(0) if closing else ""
            core = core[: len(core) - len(stop)]
            ends = list(_CLAUSE_SENTENCE_END.finditer(core))
            keep, moved = (core[: ends[-1].start()], core[ends[-1].end() :]) if ends else ("", core)
            moved = _CLAUSE_LEAD.sub("", moved).rstrip()
            if not re.search(r"\w", moved):
                current += text.rstrip()
                continue
            head = (current + lead_stop + keep).rstrip(" ,;")
            if head.strip():
                rendered_head = head if head.endswith((".", "!", "?")) else f"{head}."
                current = f"{rendered_head} "
            else:
                current = ""
            date = next((entry.date for entry in holders if entry.date), None)
            # TASK-1079 item 8 — one label for every clinic record: "Earlier record (<date>)".
            # Round 11 follow-up — a sentence that already carries it is not labelled twice.
            if not _RECORD_LABEL_PARTS.match(moved):
                current += "Earlier record" + (f" ({date})" if date else "") + ": "
            current += moved + stop
        rendered.append(current)
    return "\n".join(rendered) if changed else body


def _block_titles(plan: NotePlanV1) -> set[str]:
    titles: set[str] = set()
    for block in plan.blocks:
        if block.role != "pre_summary":
            continue
        first = next((line for line in block.content.splitlines() if line.strip()), "")
        if first and "·" not in first and not re.search(r"\d", first) and len(first.split()) <= 8:
            titles.add(_title_key(first))
    return titles


def _title_key(line: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"[#*_:]+", " ", line)).strip().lower()


def _without_block_titles(body: str, titles: set[str]) -> str:
    lines = body.split("\n")
    kept = [line for line in lines if not (line.strip() and _title_key(line) in titles)]
    return body if len(kept) == len(lines) else "\n".join(kept).strip()


# --- TASK-1076 ------------------------------------------------------------------------------------

#: Words a sentence restating a record adds around it ("Patient reports …", "… was noted"): they
#: neither support nor contradict a citation. A lexicon of the post-pass, not a setting.
_FILLER_WORDS = frozenset(
    "patient patients report reports reported reporting state states stated noted notes note "
    "says said mention mentions mentioned documented today history shows showed show includes "
    "included include given currently current previous previously regular regularly also which "
    "there about having being consultation vitals visit".split()
)
_STEM_SUFFIXES = ("ing", "ed", "es", "s", "ly")
_FUZZY_MIN = 6
_FUZZY_LIMIT = 2


def _stem(word: str) -> str:
    for suffix in _STEM_SUFFIXES:
        if word.endswith(suffix) and len(word) - len(suffix) >= 4:
            return word[: -len(suffix)]
    return word


def _content_word(token: str) -> bool:
    return len(token) >= 4 and token not in _FILLER_WORDS


class _Vocab:
    """The words of a source, matched by word, by stem, or within two edits for a long word
    ("ocassional" is the clinic's "occasional")."""

    def __init__(self, tokens: Iterable[str]) -> None:
        self.words = frozenset(tokens)
        self._stems = frozenset(_stem(word) for word in self.words if not _NUMBER.match(word))
        self._long: dict[str, list[str]] = {}
        for word in self.words:
            if len(word) >= _FUZZY_MIN and not _NUMBER.match(word):
                self._long.setdefault(word[0], []).append(word)

    def has(self, word: str) -> bool:
        if word in self.words:
            return True
        if _NUMBER.match(word):
            return False
        if _stem(word) in self._stems:
            return True
        if len(word) < _FUZZY_MIN:
            return False
        return any(
            _edit_distance(word, other, _FUZZY_LIMIT) <= _FUZZY_LIMIT
            for other in self._long.get(word[0], ())
        )

    def covers(self, tokens: Sequence[str]) -> bool:
        """Every number of ``tokens`` and three quarters of its words are this source's."""
        if not tokens:
            return False
        numbers = [token for token in tokens if _NUMBER.match(token)]
        if not all(number in self.words for number in numbers):
            return False
        return sum(self.has(token) for token in tokens) / len(tokens) >= _HISTORY_COVERAGE


def _covering_entry(tokens: Sequence[str], entries: Sequence[_Entry]) -> _Entry | None:
    """The earlier record that carries the sentence — a dated one first, the latest first."""
    if len(tokens) < _HISTORY_MIN_WORDS:
        return None
    holders = [entry for entry in entries if _Vocab(entry.tokens).covers(tokens)]
    return _largest_share_entry(tokens, holders)


def _largest_share_entry(tokens: Sequence[str], holders: Sequence[_Entry]) -> _Entry | None:
    """TASK-1119 AC-5 — the dated record that carries most of the sentence: several records share
    its words, and the latest of them was GEN's "STOP glimepiride" note for a plan copied from the
    note before it. Two dates tied give the entry no date (the policy of :func:`_loose_entry_date`).
    """
    if not holders:
        return None
    dated = [entry for entry in holders if entry.date]
    if not dated:
        return holders[0]

    def share(entry: _Entry) -> float:
        vocab = _Vocab(entry.tokens)
        return sum(vocab.has(token) for token in tokens) / len(tokens)

    top = max(share(entry) for entry in dated)
    best = [entry for entry in dated if share(entry) == top]
    if len({entry.date for entry in best}) > 1:
        return _Entry(None, best[0].text, best[0].tokens)
    return best[0]


@dataclass(frozen=True)
class _SpokenLine:
    label: str  # stored form, ``S7 E1``
    seq: int | None
    text: str  # normalised
    vocab: _Vocab


def _spoken_lines(plan: NotePlanV1, texts: Mapping[str, list[str]]) -> list[_SpokenLine]:
    lines: list[_SpokenLine] = []
    for block in plan.blocks:
        if block.role not in ("encounter_transcript", "attachment_transcript"):
            continue
        for row in block.content.splitlines():
            lead = _LEAD_LABEL.match(row)
            if not lead:
                continue
            stored = _with_encounter(lead.group("label"), texts)
            seq = re.search(r"E(\d+)$", stored)
            text = _normalise(_strip_lead_label(row))
            lines.append(
                _SpokenLine(stored, int(seq.group(1)) if seq else None, text, _Vocab(_tokens(text)))
            )
    return lines


def _line_stating(
    numbers: Sequence[str],
    words: Sequence[str],
    spoken: Sequence[_SpokenLine],
    cited: Collection[str],
) -> str | None:
    """The first transcript line not already cited that states every number with one word."""
    for line in spoken:
        if line.label.split()[0] in cited:
            continue
        if all(n in line.vocab.words for n in numbers) and any(line.vocab.has(w) for w in words):
            return line.label
    return None


def _with_label(run: str, label: str) -> str:
    """``[S88 E2]`` → ``[S88 E2, S7 E1]``; a run at the stored cap keeps its first labels."""
    bodies = _CITATION.findall(run)
    if not bodies:
        return run
    labels = [part.strip() for part in bodies[-1].split(",") if part.strip()]
    labels = [*labels[: _MAX_STORED_CITATION_LABELS - 1], label]
    at = run.rfind("[")
    return f"{run[:at]}[{', '.join(labels)}]{run[run.rfind(']') + 1 :]}"


# Third person (item 5) ---------------------------------------------------------------------------

_PERSON_WORD = re.compile(
    r"(?<![\w'’])(?:I(?:['’](?:m|ve|ll|d))?|my|me|mine|myself|you(?:['’](?:re|ve|ll|d))?|your|"
    r"yours|yourself)(?![\w'’])",
    re.IGNORECASE,
)
_SECOND_PERSON = re.compile(r"(?<![\w'’])you(?:['’](?:re|ve|ll|d))?|(?<![\w'’])your", re.IGNORECASE)
_WORD_PARTS = re.compile(
    r"^(?P<pre>[\"'(“‘]*)(?P<core>[A-Za-z][A-Za-z'’]*)(?P<post>.*)$", re.DOTALL
)
#: A word before which a capital "I" is a numeral ("type I", "stage I").
_ROMAN_BEFORE = frozenset(
    "type stage grade class phase level lead part schedule tier cn nerve degree factor category "
    "mobitz troponin collagen complex".split()
)
_ADVERBS = frozenset(
    "also just only usually still now then really already never always often sometimes mostly "
    "normally generally even".split()
)
_KEPT_VERBS = frozenset(
    "can could would should will may might must did didn't can't cannot won't couldn't wouldn't "
    "shouldn't had hadn't used took went felt got came saw began gave ate ran said told thought "
    "made knew slept woke fell kept left lost became".split()
)
_IRREGULAR = {
    "am": "is", "are": "is", "have": "has", "were": "was", "do": "does", "don't": "doesn't",
    "haven't": "hasn't", "aren't": "isn't", "go": "goes",
}  # fmt: skip
_CLAUSE_OPENERS = frozenset(
    "and but so if when because that as since while before after until then or".split()
)


def _third(verb: str) -> str:
    low = verb.lower().replace("’", "'")
    if low in _IRREGULAR:
        return _IRREGULAR[low]
    if low in _KEPT_VERBS or low.endswith("ed") or not low.replace("'", "").isalpha():
        return verb
    if low.endswith(("s", "sh", "ch", "x", "z", "o")):
        return f"{verb}es"
    if low.endswith("y") and len(low) > 1 and low[-2] not in "aeiou":
        return f"{verb[:-1]}ies"
    return f"{verb}s"


#: TASK-1092 w3b N4 — a word in brackets of its own ("(hs)", "(rarely)").
_PARENTHESISED = re.compile(r"^\(.*\)[.,;:!?]*$")
#: TASK-1092 w3b N9 — the doctor's "come back to me" is "come back": the note names no "me".
_BACK_TO_ME = re.compile(r"\b(back)\s+to\s+me\b", re.IGNORECASE)
_BACK_TO_THEM = re.compile(r"\b(back)\s+to\s+them\b", re.IGNORECASE)


def _numeral_i(words: Sequence[str], at: int) -> bool:
    """TASK-1092 w3b N4 — a capital "I" after a capitalised name and before a bracket, a colon or a
    number is a numeral (e2e r18: "Troponin I (hs): 12 ng/L" → "Troponin the patient (hses)")."""
    previous = words[at - 1] if at else ""
    following = words[at + 1] if at + 1 < len(words) else ""
    named = bool(re.fullmatch(r"[A-Z][a-z]+", previous))
    shaped = words[at].startswith("I:") or following[:1] in ("(", ":") or following[:1].isdigit()
    return named and shaped


def _convert_person(text: str, doctor: bool, starts: bool, keep_me: bool = False) -> str:
    pieces = re.split(r"(\s+)", text)
    words = pieces[0::2]
    out = list(words)
    skip: set[int] = set()
    subject = "the doctor" if doctor else "the patient"
    for at, word in enumerate(words):
        if at in skip:
            continue
        match = _WORD_PARTS.match(word)
        if not match:
            continue
        core = match.group("core")
        low = core.lower().replace("’", "'")
        previous = words[at - 1] if at else ""
        prev_core = re.sub(r"[^a-z']", "", previous.lower())
        sentence_start = (at == 0 and starts) or bool(re.search(r"[.!?]$", previous))
        clause_start = sentence_start or at == 0 or previous.endswith((",", ";", ":"))
        clause_start = clause_start or prev_core in _CLAUSE_OPENERS
        replacement: str | None = None
        verb_after = False
        if core in ("I", "I'm", "I’m", "I've", "I’ve", "I'll", "I’ll", "I'd", "I’d"):
            if prev_core in _ROMAN_BEFORE or (core == "I" and _numeral_i(words, at)):
                continue
            tail = low[1:]
            replacement = subject + {
                "'m": " is",
                "'ve": " has",
                "'ll": " will",
                "'d": " would",
            }.get(tail, "")
            verb_after = not tail and not match.group("post")
        elif low == "my":
            replacement = "the doctor's" if doctor else "their"
        elif low in ("me", "myself") and keep_me:
            continue
        elif low in ("me", "myself"):
            replacement = "the doctor" if doctor else ("them" if low == "me" else "themselves")
        elif low == "mine":
            replacement = "the doctor's" if doctor else "theirs"
        elif low in ("your", "yours"):
            replacement = "the patient's"
        elif low == "yourself":
            replacement = "themselves"
        elif low in ("you're", "you've", "you'll", "you'd"):
            replacement = (
                "the patient"
                + {"'re": " is", "'ve": " has", "'ll": " will", "'d": " would"}[low[3:]]
            )
        elif low == "you":
            replacement = "the patient"
            verb_after = clause_start and not match.group("post")
        if replacement is None:
            continue
        if (
            sentence_start
            or (at == 0 and starts)
            or (core[0].isupper() and core not in ("I",) and at == 0)
        ):
            replacement = replacement[0].upper() + replacement[1:]
        out[at] = f"{match.group('pre')}{replacement}{match.group('post')}"
        if verb_after:
            nxt = at + 1
            # TASK-1092 w3b N4 — a parenthesised word ("(hs)", "(rarely)") is never the verb.
            while nxt < len(words) and (
                words[nxt].lower() in _ADVERBS or _PARENTHESISED.match(words[nxt])
            ):
                nxt += 1
            if nxt < len(words):
                verb = _WORD_PARTS.match(words[nxt])
                if verb and verb.group("core").islower():
                    out[nxt] = (
                        f"{verb.group('pre')}{_third(verb.group('core'))}{verb.group('post')}"
                    )
                    skip.add(nxt)
    pieces[0::2] = out
    return "".join(pieces)


def _third_person_sentence(
    sentence: str, clinician: Collection[str] = (), back_to_me: Collection[str] = ()
) -> str:
    cited = [label for body in _CITATION.findall(sentence) for label in _SOURCE_LABEL.findall(body)]
    # TASK-1092 w6a R20-7 — a sentence citing a clinician's "come back to me" is the clinician's
    # return instruction, whoever else it cites (e2e r20: "[S52 E1, S53 E1]" — the patient's "I will
    # come back" beside it — read as the patient's and wrote "come back to them"); a stored "them" of
    # that instruction is the same rewrite and is undone.
    clinician_return = any(label in back_to_me for label in cited)
    if clinician_return:
        sentence = _BACK_TO_THEM.sub(r"\1", _BACK_TO_ME.sub(r"\1", sentence))
    prose = _CITATION.sub(" ", sentence)
    if not _PERSON_WORD.search(prose):
        return sentence
    # TASK-1092 w3b N4 — a sentence a report states ([R…]) is the report's text, never speech.
    if any(label.startswith("R") for label in cited):
        return sentence
    spoken = [label for label in cited if label[0] in "SA"]
    # TASK-1092 w3b N9 — a sentence citing only the clinician's lines is the clinician's: its "me" is
    # the doctor, never the patient. "Come back to me" is written neutrally ("come back today"); any
    # other "me" of the clinician is kept (e2e r18: "Please come back to them today").
    by_clinician = bool(spoken) and all(label in clinician for label in spoken)
    doctor = bool(_SECOND_PERSON.search(prose))
    if doctor or by_clinician:
        sentence = _BACK_TO_ME.sub(r"\1", sentence)
    parts = re.split(r"(\[[^\]]*\])", sentence)
    return "".join(
        (
            part
            if part.startswith("[")
            else _convert_person(part, doctor, index == 0, keep_me=by_clinician and not doctor)
        )
        for index, part in enumerate(parts)
    )


def _third_person(
    body: str, clinician: Collection[str] = (), back_to_me: Collection[str] = ()
) -> str:
    """First person copied from the transcript, in the third person: a sentence with "you" is the
    doctor's ("I am sending you" → "The doctor is sending the patient"), any other the patient's
    ("when I climb the stairs" → "when the patient climbs the stairs")."""
    if not body.strip() or not (
        _PERSON_WORD.search(body) or (back_to_me and _BACK_TO_THEM.search(body))
    ):
        return body
    line_count = len(body.split("\n"))
    sentences = _sentences(body)
    changed = False
    for sentence in sentences:
        converted = _third_person_sentence(sentence.text, clinician, back_to_me)
        changed = changed or converted != sentence.text
        sentence.text = converted
    return _render(sentences, line_count) if changed else body


# A dose change stated as one ("increased from X to Y", item 5) -----------------------------------


@dataclass(frozen=True)
class _DoseChange:
    drug: str
    current: frozenset[tuple[str, str | None]]
    earlier: tuple[str, str | None]
    earlier_label: str
    verb: str


#: A drug stated as continued or newly started at its dose is not a merged dose change.
_DOSE_KEPT = re.compile(r"\b(?:continu|start|began|begin|initiat|commenc|same)\w*", re.IGNORECASE)
_LEDGER_DOSE_CHANGE = re.compile(r"^\s*(?P<id>E\d+-F\d+)\s+dose_change:\s*(?P<statement>[^\[]*)")


def _dose_changes(plan: NotePlanV1, texts: Mapping[str, list[str]]) -> dict[str, _DoseChange]:
    """Per drug a dose change of this consultation changed: its current doses, and the earlier dose
    a transcript line states with the line's label."""
    facts = plan.coverage.critical_facts or []
    changed: set[str] = set()
    for fact in facts:
        if fact.kind == "dose_change":
            statement = _ledger_statement(fact.fact_id, texts) or " ".join(fact.anchors)
            if name := _substance_name(fact.key, statement, False):
                changed.add(name)
    for block in plan.blocks:
        if block.role == "encounter_ledger":
            for row in block.content.splitlines():
                if (m := _LEDGER_DOSE_CHANGE.match(row)) and (
                    name := _substance_name("", m.group("statement"), False)
                ):
                    changed.add(name)
    if not changed:
        return {}
    current = _current_doses(plan, superseded_facts(facts, texts), texts)
    out: dict[str, _DoseChange] = {}
    for line in _spoken_lines(plan, texts):
        for m in _DRUG_DOSE.finditer(line.text):
            drug = m.group("drug")
            entry = current.get(drug)
            if drug not in changed or drug in out or entry is None:
                continue
            # TASK-1079 r14 — "did you say atorvastatin twenty milligrams?" states nobody's dose.
            if _in_question(line.text, m.end()):
                continue
            dose = (canonical_number(m.group("value")), canonical_unit(m.group("unit")))
            if dose in entry.doses:
                continue
            same = [value for value, unit in entry.doses if unit == dose[1]]
            verb = "changed"
            if same:
                verb = "increased" if float(same[0]) > float(dose[0]) else "decreased"
            out[drug] = _DoseChange(drug, frozenset(entry.doses), dose, line.label, verb)
    return out


def _in_question(text: str, at: int) -> bool:
    """The sentence of ``text`` running through ``at`` is a question (it ends with "?")."""
    end = re.search(r"[.!?]", text[at:])
    return end is not None and end.group(0) == "?"


def _dose_text(dose: tuple[str, str | None]) -> str:
    return f"{dose[0]} {dose[1]}" if dose[1] else dose[0]


def _with_dose_origin(body: str, changes: Mapping[str, _DoseChange]) -> str:
    """A clause stating a changed drug at its new dose, with no word of a change and not the
    earlier dose, says what it changed from: "Metformin 1000mg twice daily [S88 E2]" →
    "Metformin 1000mg twice daily (increased from 500 mg) [S88 E2, S7 E1]"."""
    if not changes or not body.strip():
        return body
    rendered: list[str] = []
    changed = False
    for line in body.split("\n"):
        current = ""
        for text, run, _ in _clauses(line):
            clause = _normalise(_ANY_BRACKET.sub(" ", text))
            change = next(
                (
                    changes[m.group("drug")]
                    for m in _DRUG_DOSE.finditer(clause)
                    if m.group("drug") in changes
                    and (canonical_number(m.group("value")), canonical_unit(m.group("unit")))
                    in changes[m.group("drug")].current
                ),
                None,
            )
            # TASK-1077 item 4 — "Metformin increased to one thousand milligrams twice daily": the
            # change is worded, the dose it changed from is in another sentence or encounter.
            worded = _worded_change_without_origin(text, clause, changes)
            if worded is not None:
                found, at = worded
                changed = True
                current += f"{text[:at]}from {_dose_text(found.earlier)} {text[at:]}"
                current += _with_label(run, found.earlier_label) if run else ""
                continue
            if (
                change is None
                or _DOSE_CHANGE.search(clause)
                or _DOSE_KEPT.search(clause)
                or _EARLIER_DOSE.search(clause)
                or _value_in(clause, change.earlier[0])
            ):
                current += text + run
                continue
            origin = f" ({change.verb} from {_dose_text(change.earlier)})"
            # TASK-1092 w3b N3 — in a list of dosed drugs the origin follows the changed drug's own
            # part, never the clause's end (the last drug); unplaceable, it is left out.
            if len({m.group("drug") for m in _DRUG_DOSE.finditer(clause)}) > 1:
                end = _drug_part_end(text, change)
                if end is None:
                    current += text + run
                    continue
                changed = True
                cite = _with_label(run, change.earlier_label) if run else ""
                if not run:
                    origin = f"{origin} [{change.earlier_label}]"
                current += f"{text[:end]}{origin}{text[end:]}{cite}"
                continue
            changed = True
            body_text = text.rstrip()
            punct = re.search(r"[.;,!?]+$", body_text)
            stop = punct.group(0) if punct else ""
            body_text = body_text[: len(body_text) - len(stop)]
            if run:
                current += f"{body_text}{origin}{stop} {_with_label(run, change.earlier_label)}"
            else:
                current += f"{body_text}{origin} [{change.earlier_label}]{stop}"
                if text != text.rstrip():
                    current += text[len(text.rstrip()) :]
        rendered.append(current)
    return "\n".join(rendered) if changed else body


#: TASK-1092 w3b N3 — where one drug's part of a medication list ends: "; ", ", ", ", and ", " and ".
_DRUG_PART_BREAK = re.compile(r"\s*;\s*|,\s+(?:and\s+)?|\s+and\s+", re.IGNORECASE)


def _drug_part_end(text: str, change: _DoseChange) -> int | None:
    """Where the part of a list clause ``text`` stating ``change``'s drug at its current dose ends
    (before its own stop), or ``None`` unless exactly one part does (e2e r18: "…; Atorvastatin 10
    milligrams at night (increased from 500 mg)" — metformin's origin on the last drug)."""
    breaks = list(_DRUG_PART_BREAK.finditer(text))
    starts = [0, *(m.end() for m in breaks)]
    ends = [*(m.start() for m in breaks), len(text)]
    hits: list[int] = []
    for start, end in zip(starts, ends, strict=True):
        part = _normalise(_ANY_BRACKET.sub(" ", text[start:end]))
        if any(
            m.group("drug") == change.drug
            and (canonical_number(m.group("value")), canonical_unit(m.group("unit")))
            in change.current
            for m in _DRUG_DOSE.finditer(part)
        ):
            stop = re.search(r"[\s.;,!?]+$", text[start:end])
            hits.append(end - len(stop.group(0)) if stop else end)
    return hits[0] if len(hits) == 1 else None


#: TASK-1078 V-2 — a drug and its dose, a colon allowed between ("Metformin: 500 mg").
_DRUG_DOSE_LOOSE = re.compile(
    r"(?<![\w-])(?P<drug>[a-z][a-z-]{2,})[:\s]+(?P<value>\d+(?:\.\d+)?)\s*"
    r"(?P<unit>mg|mcg|g|ml|iu)(?![a-z0-9/])"
)
_CURRENT_WORD = re.compile(r"\b(?:current(?:ly)?|presently|now)\s+", re.IGNORECASE)


def _superseded_dose_as_earlier(body: str, changes: Mapping[str, _DoseChange]) -> str:
    """TASK-1078 V-2 — a clause stating a changed drug at the dose the change REPLACED, with no
    word of the change or of the past, is never this visit's current dose: "Current medications
    include metformin five hundred milligrams … [S7 E1]" (e2e r7 L2 enc 2, metformin increased to
    1000 mg the same visit) → "Medications include metformin five hundred milligrams … (since
    increased to 1000 mg) [S7 E1]"."""
    if not changes or not body.strip():
        return body
    rendered: list[str] = []
    changed = False
    for line in body.split("\n"):
        current = ""
        for text, run, _ in _clauses(line):
            clause = _normalise(_ANY_BRACKET.sub(" ", text))
            found = next(
                (
                    changes[m.group("drug")]
                    for m in _DRUG_DOSE_LOOSE.finditer(clause)
                    if m.group("drug") in changes
                    and (canonical_number(m.group("value")), canonical_unit(m.group("unit")))
                    == changes[m.group("drug")].earlier
                ),
                None,
            )
            if (
                found is None
                or _DOSE_CHANGE.search(clause)
                or _EARLIER_DOSE.search(clause)
                or _ALREADY_HISTORY.search(text)
                or "since" in clause.split()
                or any(_value_in(clause, value) for value, _ in found.current)
            ):
                current += text + run
                continue
            same = sorted(dose for dose in found.current if dose[1] == found.earlier[1])
            new = same[0] if same else sorted(found.current)[0]
            body_text = text.rstrip()
            punct = re.search(r"[.;,!?]+$", body_text)
            stop = punct.group(0) if punct else ""
            body_text = body_text[: len(body_text) - len(stop)]
            starts = _CURRENT_WORD.match(body_text.lstrip()) is not None
            body_text = _CURRENT_WORD.sub("", body_text, count=1)
            at = len(body_text) - len(body_text.lstrip())
            if starts and at < len(body_text):
                body_text = body_text[:at] + body_text[at].upper() + body_text[at + 1 :]
            origin = f" (since {found.verb} to {_dose_text(new)})"
            current += f"{body_text}{origin}{stop} {run}" if run else f"{body_text}{origin}{stop}"
            if not run and text != text.rstrip():
                current += text[len(text.rstrip()) :]
            changed = True
        rendered.append(current)
    return "\n".join(rendered) if changed else body


# Earlier encounter, interval, negatives (items 1, 4, 5) ------------------------------------------

_ENCOUNTER_BLOCK = re.compile(r"^Encounter (?P<seq>\d+) transcript\b")
_UTC_TIME = re.compile(r"\d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC")
_AFTER_ENCOUNTER = re.compile(r"(?P<d>\d+ (?:minute|hour|day)s?) after Encounter (?P<k>\d+)")
_FINDINGS_TITLE = re.compile(
    r"\b(?:exam\w*|vitals?|findings?|complications?|complaints?|updates?|investigations?)\b",
    re.IGNORECASE,
)
#: A section of reasoning: its citations name the evidence for a conclusion, not its words.
_INFERENCE_TITLE = re.compile(
    r"\b(?:assessment|diagnos\w*|impression|plan|problems?|summary|differential)\b", re.IGNORECASE
)
_PAST_TITLE = re.compile(r"\b(?:past|previous|prior|earlier)\b", re.IGNORECASE)
_INTERVAL_TITLE = re.compile(r"\binterval\b", re.IGNORECASE)
_NAMES_ENCOUNTER = re.compile(
    r"\bencounter\s+\d|\b(?:earlier|previous(?:ly)?|prior|clinic)\b", re.IGNORECASE
)
_VITALS_LEAD = re.compile(r"^Vitals stated in this consultation:\s*", re.IGNORECASE)
_NEGATIVE = re.compile(r"^(?:no|denies|denied|nil|negative for|without)\b", re.IGNORECASE)
_PLACEHOLDER_TEXT = re.compile(
    r"^\s*(?:not (?:discussed|stated|documented|recorded|mentioned|available|applicable|"
    r"supplied|provided)|none|nil|n/?a)\s*[.]?\s*$",
    re.IGNORECASE,
)


def _encounters(plan: NotePlanV1) -> tuple[dict[int, str | None], tuple[str, int] | None]:
    """Each spoken encounter's start time (as its block label states it), and the interval since
    the previous encounter as the current encounter's label states it."""
    times: dict[int, str | None] = {}
    interval: tuple[str, int] | None = None
    for block in plan.blocks:
        if block.role != "encounter_transcript" or not (m := _ENCOUNTER_BLOCK.match(block.label)):
            continue
        seq = int(m.group("seq"))
        time = _UTC_TIME.search(block.label)
        times[seq] = time.group(0) if time else None
        if seq == max(times) and (after := _AFTER_ENCOUNTER.search(block.label)):
            interval = (after.group("d"), int(after.group("k")))
    return times, interval


def _cited_encounters(sentence: str, segment_encounters: Mapping[str, str]) -> set[int]:
    seqs: set[int] = set()
    for body in _CITATION.findall(sentence):
        for m in _LABEL_WITH_ENCOUNTER.finditer(body):
            label = m.group("label")
            if not label.startswith("S"):
                continue
            tag = m.group("encounter") or segment_encounters.get(label)
            if tag:
                seqs.add(int(tag[1:]))
    return seqs


def _label_earlier_encounter(
    body: str, times: Mapping[int, str | None], segment_encounters: Mapping[str, str]
) -> str:
    """A sentence citing only earlier encounters of the consultation is that encounter's:
    ``Encounter 1 (2026-10-18 11:29 UTC): BP 150/95 mmHg [S8 E1]``."""
    last = max(times) if times else 0
    if last < 2 or not body.strip():
        return body
    line_count = len(body.split("\n"))
    sentences = _sentences(body)
    changed = False
    for sentence in sentences:
        seqs = _cited_encounters(sentence.text, segment_encounters)
        if not seqs or max(seqs) >= last or _NAMES_ENCOUNTER.search(sentence.text):
            continue
        seq = max(seqs)
        marker = _LIST_MARKER.match(sentence.text)
        lead = marker.group(0) if marker else ""
        rest = _VITALS_LEAD.sub("", sentence.text[len(lead) :])
        time = times.get(seq)
        sentence.text = f"{lead}Encounter {seq}{f' ({time})' if time else ''}: {rest}"
        changed = True
    return _render(sentences, line_count) if changed else body


def _state_interval(body: str, interval: tuple[str, int] | None) -> str:
    """An interval section states the time since the previous encounter, never the follow-up."""
    if interval is None:
        return body
    duration, seq = interval
    if contains(_normalise(_ANY_BRACKET.sub(" ", body)), duration):
        return body
    return f"{duration} since Encounter {seq} of this consultation."


def _without_unsupported_negatives(
    body: str,
    history: Sequence[_HistoryLine],
    entries: Sequence[_Entry],
    spoken: _Vocab,
    flag: Callable[[str], None],
) -> str:
    """An uncited negative ("No history of smoking.") no transcript line and no earlier record
    states is not written; the coverage says what was taken out."""
    if not body.strip():
        return body
    line_count = len(body.split("\n"))
    sentences = _sentences(body)
    kept: list[_Sentence] = []
    for sentence in sentences:
        text = _LIST_MARKER.sub("", sentence.text)
        tokens = _tokens(_normalise(text))
        if (
            _CITATION.search(sentence.text)
            or not _NEGATIVE.match(text)
            or _ALREADY_HISTORY.search(text)
            or len(tokens) < 2
            or spoken.covers(tokens)
            or _restated_history(text, history) is not None
            or _covering_entry(tokens, entries) is not None
        ):
            kept.append(sentence)
            continue
        flag(f'Removed "{text.strip()}": no transcript line or earlier record states it.')
    return body if len(kept) == len(sentences) else _render(kept, line_count)


# --- TASK-1077 (e2e r6) ---------------------------------------------------------------------------
# The note structure (the document template's sections, headings and order) is owner-approved and
# never changed: each rule rewrites, cites or moves text between the sections the template has.

_NOT_DISCUSSED = "Not discussed"

#: Item 1 — an input block's name written as a citation ("[PRE_VISITS]", "[PRE_SUMMARY]"): an
#: upper-case tag every word of which names an input block. A redaction placeholder ("[NAME]") is
#: none of them and stays.
_UPPER_TAG = re.compile(r"[ \t]*\[(?P<tag>[A-Z][A-Z0-9]*(?:[_ -][A-Z0-9]+)*)\]")
_BLOCK_TAG_WORDS = frozenset(
    "pre prev previous visit visits summary summaries result results today history histories plan "
    "draft ledger encounter encounters clinic record records note notes context transcript data "
    "section block earlier prior repair review".split()
)
#: Item 1 — LaTeX and HTML spellings of a unit or symbol, as plain text ("$\mu$IU/mL" → "µIU/mL").
_SYMBOLS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"\$?\\mu\b\$?|&micro;|&mu;"), "µ"),
    (re.compile(r"\$?\\geq?\b\$?|&ge;"), "≥"),
    (re.compile(r"\$?\\leq?\b\$?|&le;"), "≤"),
    (re.compile(r"\$?\\times\b\$?|&times;"), "×"),
    (re.compile(r"\$?\\pm\b\$?|&plusmn;"), "±"),
    (re.compile(r"\$?\^\{?\\circ\}?\$?|&deg;"), "°"),
    (re.compile(r"&lt;"), "<"),
    (re.compile(r"&gt;"), ">"),
    (re.compile(r"&amp;"), "&"),
)


def _without_internal_tags(body: str) -> str:
    """Item 1 — internal block tags out, LaTeX / HTML symbols as plain text."""

    def _tag(match: re.Match[str]) -> str:
        words = re.split(r"[_ -]+", match.group("tag").lower())
        if all(word in _BLOCK_TAG_WORDS or word.isdigit() for word in words) and (
            len(words) > 1 or words[0] in _BLOCK_TAG_WORDS - {"plan", "note", "notes", "data"}
        ):
            return ""
        return match.group(0)

    out = _UPPER_TAG.sub(_tag, body)
    for pattern, symbol in _SYMBOLS:
        out = pattern.sub(symbol, out)
    # TASK-1079 item 4 — "$0.81 \text{ mg/dL}$" → "0.81 mg/dL".
    out = _plain_latex(out)
    if out != body:
        out = re.sub(r"[ \t]+([.,;:!?])", r"\1", out)
    return out


#: Item 2 — a quoted example inside a directive is what the note SHOULD write; never an echo.
_QUOTED = re.compile(r"\"[^\"]*\"|“[^”]*”|`[^`]*`")
_FACT_ROW = re.compile(r"^\s*E\d+-F\d+\s")
#: A row that carries this consultation's readings or interval: data, never a directive to echo.
_DATA_ROW = re.compile(r"^\s*(?:vitals stated|interval since last visit)\b", re.IGNORECASE)
_PLAIN_WORD = re.compile(r"[a-z0-9]+")
_ECHO_GRAM = 4
_ECHO_SHARE = 0.6
_ECHO_MIN_WORDS = 6


def _plain_words(text: str) -> list[str]:
    return _PLAIN_WORD.findall(_CITATION.sub(" ", text).lower())


def _directive_grams(plan: NotePlanV1) -> set[tuple[str, ...]]:
    """The word 4-grams of the composed directive lines and block labels (a fact row, a vitals row
    and a quoted example excepted) — what the note must never copy."""
    grams: set[tuple[str, ...]] = set()
    for block in plan.blocks:
        if block.role != "encounter_ledger":
            continue
        for line in [block.label, *block.content.splitlines()]:
            if _FACT_ROW.match(line):
                continue
            if _DATA_ROW.match(line):
                # TASK-1078 V-3 — the row's data is its first sentence; what follows it ("Every
                # vital in the history and results blocks is an earlier record: …") is a directive.
                parts = _SENTENCE_SPLIT.split(line, maxsplit=1)
                if len(parts) < 3:
                    continue
                line = parts[2]
            words = _plain_words(_QUOTED.sub(" ", line))
            grams.update(zip(*(words[at:] for at in range(_ECHO_GRAM)), strict=False))
    return grams


def _echoes(text: str, grams: set[tuple[str, ...]]) -> bool:
    # Round 11 follow-up — a record's or an encounter's label is not what the sentence copies: the
    # post-pass's own "Encounter 1 (2026-10-19 07:18 UTC):" shares its time with the ledger's labels
    # (e2e r11: "Encounter 1 (…): Allergy: penicillin (rash) [S5 E1]." went as a directive echo).
    words = _plain_words(_LEADS.sub(" ", text))
    if len(words) < _ECHO_MIN_WORDS:
        return False
    covered: set[int] = set()
    for at in range(len(words) - _ECHO_GRAM + 1):
        if tuple(words[at : at + _ECHO_GRAM]) in grams:
            covered.update(range(at, at + _ECHO_GRAM))
    return len(covered) / len(words) >= _ECHO_SHARE


#: TASK-1078 item 2 — a record's or an encounter's label with nothing after it ("From the clinic
#: record (2025-06-20):.") is not note text.
_EMPTY_LABEL = re.compile(
    r"^\s*(?:[-*•–—]+\s*)?(?:earlier record|from the clinic record|clinic record|encounter \d+)"
    r"\s*(?:\([^)]*\))?\s*:?\s*[.!?]*\s*$",
    re.IGNORECASE,
)

#: TASK-1078 V-3 — the composed "no vitals" row's data sentence, copied as note text.
_NO_VITALS_ROW = re.compile(
    r"^\s*vitals stated in this consultation:\s*(?:none|not stated|nil)\s*[.!]?\s*$", re.IGNORECASE
)


#: TASK-1078 item 2 — a clinic entry's header copied as note text ("2026-03-03 · NEPHROLOGY ·
#: Dr. … · PATIENT CASE SHEET"): date, department and author, never a clinical statement.
_RAW_ENTRY_HEADER = re.compile(
    r"(?P<date>\d{4}-\d{2}-\d{2})\s+·\s+[^·\n]+?\s+·\s+[^·\n]+?\s+·\s+[A-Z][A-Z /&-]*[A-Z]:?"
)
_HEADER_MARK = re.compile(r"⟦(?P<date>[\d-]+)⟧")
_VISITS_LEAD = re.compile(
    r"^(?P<marker>\s*(?:[-*•–—]+\s*)?)(?:earlier record(?:\s*\([^)]*\))?:\s*)?"
    r"(?:the\s+)?(?:previous|prior|earlier|past)\s+(?:visits?|records?|notes?)\s+"
    r"(?:include[sd]?|were|are|was|listed)\s*:?\s*",
    re.IGNORECASE,
)


def _without_entry_headers(body: str) -> str:
    """TASK-1078 item 2 — "Previous visits include: 2026-03-03 · NEPHROLOGY · Dr. … · PATIENT CASE
    SHEET, …" (e2e r7 L3 B): the raw headers are taken out; a sentence that said nothing else goes,
    one with clinical text left is that record's, labelled with the first header's date."""
    if not body.strip() or not _RAW_ENTRY_HEADER.search(body):
        return body
    marked = _RAW_ENTRY_HEADER.sub(lambda m: f"⟦{m.group('date')}⟧", body)
    line_count = len(marked.split("\n"))
    kept: list[_Sentence] = []
    for sentence in _sentences(marked):
        dates = [m.group("date") for m in _HEADER_MARK.finditer(sentence.text)]
        if not dates:
            kept.append(sentence)
            continue
        rest = re.sub(r"\s+", " ", _HEADER_MARK.sub(" ", sentence.text))
        rest = _VISITS_LEAD.sub(lambda m: m.group("marker"), rest.strip())
        rest = re.sub(r"(?:\s*[,;:])+\s*(?=[.!?]?$)", "", rest).strip(" ,;:")
        rest = re.sub(r"^[,;:.\s]+", "", rest)
        if len([w for w in _PLAIN_WORD.findall(rest.lower()) if len(w) >= 3]) < 2:
            continue
        if not _ALREADY_HISTORY.search(rest):
            rest = f"Earlier record ({dates[0]}): {rest[0].upper()}{rest[1:]}"
        sentence.text = rest if rest.endswith((".", "!", "?")) else f"{rest}."
        kept.append(sentence)
    return _render(kept, line_count) or _NOT_DISCUSSED


def _without_heading_lead(body: str, title: str) -> str:
    """TASK-1078 item 6 — a section's own heading written as the lead of its body ("Review of
    Previous Plan & Adherence: Encounter 1 …", e2e r7 L2 enc 2) is not note text."""
    if not title.strip() or not body.strip():
        return body
    lead = re.compile(
        rf"^(?P<marker>\s*(?:[-*•–—]+\s*)?)[*_#\s]*{re.escape(title)}[*_\s]*:\s*", re.I
    )
    lines = [lead.sub(lambda m: m.group("marker"), line, count=1) for line in body.split("\n")]
    out = "\n".join(lines)
    if out == body:
        return body
    return out.strip() or _NOT_DISCUSSED


def _without_empty_labels(body: str) -> str:
    if not body.strip():
        return body
    line_count = len(body.split("\n"))
    sentences = _sentences(body)
    kept = [
        s for s in sentences if not (_EMPTY_LABEL.match(s.text) or _NO_VITALS_ROW.match(s.text))
    ]
    if len(kept) == len(sentences):
        return body
    return _render(kept, line_count) or _NOT_DISCUSSED


def _without_directive_echo(body: str, grams: set[tuple[str, ...]]) -> str:
    """Item 2 — a sentence (or a dash-set part of one) that copies a composed directive is not
    note text."""
    if not grams or not body.strip():
        return body
    line_count = len(body.split("\n"))
    kept: list[_Sentence] = []
    changed = False
    for sentence in _sentences(body):
        parts = re.split(r"\s+[—–]\s+", sentence.text)
        left = [part for part in parts if not _echoes(part, grams)]
        if len(left) == len(parts):
            kept.append(sentence)
            continue
        changed = True
        if left:
            text = " — ".join(left).rstrip()
            sentence.text = text if text.endswith((".", "!", "?")) else f"{text}."
            kept.append(sentence)
    if not changed:
        return body
    return _render(kept, line_count) or _NOT_DISCUSSED


#: Item 3 — an encounter named where the citation belongs: "… normal (Encounter 2)."
_ENCOUNTER_MARK = re.compile(
    r"[ \t]*\((?:in |from |at |during |per )?encounter (?P<seq>\d+)\)", re.IGNORECASE
)
#: Words a sentence adds around what a line says ("… for blood sugar control", "reading in this
#: consultation"): neither support nor contradict which line it restates.
_RESTATE_FILLER = frozenset(
    "reading readings value level levels result results consultation management control".split()
)
_IN_THIS_CONSULTATION = re.compile(r"\s+(?:in|during) this (?:consultation|visit)\b", re.IGNORECASE)


def _restating_tokens(text: str) -> list[str]:
    return [
        token
        for token in _tokens(_normalise(_ANY_BRACKET.sub(" ", text)))
        if token not in _FILLER_WORDS and token not in _RESTATE_FILLER
    ]


def _lines_restating(text: str, lines: Sequence[_SpokenLine]) -> list[str]:
    """The stored labels of the lines that state the sentence, at most the stored cap."""
    tokens = _restating_tokens(text)
    if not tokens:
        return []
    labels = [line.label for line in lines if line.vocab.covers(tokens)]
    return list(dict.fromkeys(labels))[:_MAX_STORED_CITATION_LABELS]


def _encounter_lead(seq: int, times: Mapping[int, str | None]) -> str:
    time = times.get(seq)
    return f"Encounter {seq}{f' ({time})' if time else ''}: "


def _cite_sentence(text: str, labels: Sequence[str]) -> str:
    m = _CITED_TAIL.match(text)
    if m is None or not labels:
        return text
    tail = m.group("tail") or "."
    return f"{m.group('text').rstrip()} [{', '.join(labels)}]{tail}"


def _with_lead(text: str, lead: str) -> str:
    marker = _LIST_MARKER.match(text)
    head = marker.group(0) if marker else ""
    rest = text[len(head) :]
    return f"{head}{lead}{rest[0].upper()}{rest[1:]}" if rest else text


def _cite_named_encounters(
    body: str,
    lines: Sequence[_SpokenLine],
    times: Mapping[int, str | None],
    complaints: bool = False,
    exam: bool = False,
) -> str:
    """Item 3 — "(Encounter N)" in place of a citation becomes the citation of the line of that
    encounter that states the sentence; an earlier encounter's sentence is ``Encounter N (<time>):
    …``, the label every other earlier-encounter sentence carries. Round 9 D8 — in a
    ``complaints`` section, an uncited statement only an earlier encounter states is that
    encounter's, cited (a reading is :func:`_label_uncited_earlier_readings`'). TASK-1092 lane NOTE
    X4 — likewise in an ``exam`` section (e2e r17 rerun, encounter 2's Clinical Examination
    Updates: "Heart sounds were normal, no murmur. Chest clear on both sides." — encounter 1's
    examination [S34 E1], written uncited as today's)."""
    last = max(times) if times else 0
    if not body.strip() or (last < 2 and not _ENCOUNTER_MARK.search(body)):
        return body
    line_count = len(body.split("\n"))
    sentences = _sentences(body)
    current = [line for line in lines if line.seq == last]
    for sentence in sentences:
        seqs = [int(m.group("seq")) for m in _ENCOUNTER_MARK.finditer(sentence.text)]
        if not seqs and _names_a_group(sentence.text):
            continue
        if not seqs:
            # A sentence of a multi-encounter note the CURRENT encounter states, written uncited
            # (e2e r6 L2 enc 2 cited nothing): it cites the lines that state it.
            if (
                last >= 2
                and not _CITATION.search(sentence.text)
                and not _ALREADY_HISTORY.search(sentence.text)
                and not _PLACEHOLDER_TEXT.match(_LIST_MARKER.sub("", sentence.text))
            ):
                labels = _lines_restating(sentence.text, current)
                prose = _normalise(_ANY_BRACKET.sub(" ", sentence.text))
                if (
                    labels
                    or not (complaints or exam)
                    or _readings(prose)
                    or _BP_VALUE.search(prose)
                ):
                    sentence.text = _cite_sentence(sentence.text, labels)
                    continue
                # Round 9 D8 — "Patient reports chest tightness for two days …" uncited under an
                # encounter-2 complaint section (e2e r9 v2): only an EARLIER encounter states it,
                # so it is that encounter's, cited.
                earlier = [line for line in lines if line.seq is not None and line.seq < last]
                for seq in sorted({line.seq for line in earlier if line.seq}, reverse=True):
                    labels = _lines_restating(
                        sentence.text, [line for line in earlier if line.seq == seq]
                    )
                    if labels:
                        text = _cite_sentence(_IN_THIS_CONSULTATION.sub("", sentence.text), labels)
                        sentence.text = _with_lead(text, _encounter_lead(seq, times))
                        break
            continue
        text = _ENCOUNTER_MARK.sub("", sentence.text)
        seq = max(seqs)
        if not _SOURCE_LABEL.search(" ".join(_CITATION.findall(text))):
            text = _cite_sentence(text, _lines_restating(text, [x for x in lines if x.seq == seq]))
        if seq < last and not _NAMES_ENCOUNTER.search(_LIST_MARKER.sub("", text)[:12]):
            text = _with_lead(_IN_THIS_CONSULTATION.sub("", text), _encounter_lead(seq, times))
        sentence.text = text
    return _render(sentences, line_count)


_BP_VALUE = re.compile(r"(?<![\d/.])\d{2,3}/\d{2,3}(?![\d/])")


def _label_uncited_earlier_readings(
    body: str, lines: Sequence[_SpokenLine], times: Mapping[int, str | None]
) -> str:
    """Item 3 — an uncited reading only an earlier encounter states ("Blood pressure reading in
    this consultation is 150/95 mmHg") is that encounter's, cited; written once when the section
    already cites the line that states it."""
    last = max(times) if times else 0
    if last < 2 or not body.strip():
        return body
    line_count = len(body.split("\n"))
    sentences = _sentences(body)
    kept: list[_Sentence] = []
    changed = False
    for sentence in sentences:
        cites = " ".join(_CITATION.findall(sentence.text))
        prose = _normalise(_ANY_BRACKET.sub(" ", sentence.text))
        values = [value for found in _readings(prose).values() for value in found] or (
            _BP_VALUE.findall(prose)
        )
        if (
            not values
            or _SOURCE_LABEL.search(cites)
            or _ALREADY_HISTORY.search(sentence.text)
            or _NAMES_ENCOUNTER.search(_LIST_MARKER.sub("", sentence.text)[:12])
        ):
            kept.append(sentence)
            continue
        stating = [line for line in lines if all(_value_in(line.text, value) for value in values)]
        if not stating or any(line.seq == last for line in stating):
            kept.append(sentence)
            continue
        changed = True
        label = stating[0].label
        if any(label in " ".join(_CITATION.findall(other.text)) for other in sentences):
            continue
        seq = stating[0].seq or last
        text = _cite_sentence(_IN_THIS_CONSULTATION.sub("", sentence.text), [label])
        sentence.text = _with_lead(text, _encounter_lead(seq, times))
        kept.append(sentence)
    return _render(kept, line_count) if changed else body


def _without_cut_off_statements(
    body: str, cut: set[str], flag: Callable[[str], None] | None
) -> str:
    """Item 5 — a statement citing only a line Stop cut off, and stating a number, is not written:
    the number is the fragment's, not the doctor's."""
    if not cut or not body.strip():
        return body
    line_count = len(body.split("\n"))
    sentences = _sentences(body)
    kept: list[_Sentence] = []
    for sentence in sentences:
        labels = [
            label.split()[0]
            for body_ in _CITATION.findall(sentence.text)
            for label in _labels_in(body_)
        ]
        prose = _ANY_BRACKET.sub(" ", sentence.text)
        if labels and set(labels) <= cut and re.search(r"\d", prose):
            if flag is not None:
                flag(
                    f'Removed "{prose.strip(" .")}": it cites only '
                    f"{', '.join(sorted(set(labels)))}, the last line before Stop, which was cut off."
                )
            continue
        kept.append(sentence)
    if len(kept) == len(sentences):
        return body
    return _render(kept, line_count) or _NOT_DISCUSSED


#: Item 4 — a worded change ("increased to") and where its "from <dose>" goes.
_CHANGE_TO = re.compile(
    r"\b(?:increas|decreas|reduc|rais|lower|chang|titrat|adjust|up-?titrat)\w*"
    r"(?:\s+(?!to\b)[\w-]+){0,3}?\s+(?P<to>to)\b",
    re.IGNORECASE,
)


def _worded_change_without_origin(
    text: str, clause: str, changes: Mapping[str, _DoseChange]
) -> tuple[_DoseChange, int] | None:
    if not changes or re.search(r"\bfrom\b", clause) or _EARLIER_DOSE.search(clause):
        return None
    to = _CHANGE_TO.search(_ANY_BRACKET.sub(lambda m: " " * len(m.group(0)), text))
    if to is None:
        return None
    for change in changes.values():
        if (
            contains(clause, change.drug)
            and any(_value_in(clause, value) for value, _ in change.current)
            and not _value_in(clause, change.earlier[0])
        ):
            return change, to.start("to")
    return None


#: Item 6 — a sentence filed under the wrong existing section, and where it goes.
_CONSENT_TITLE = re.compile(r"\b(?:consent|education|counsel\w*)\b", re.IGNORECASE)
_ALLERGY_TEXT = re.compile(r"\ballerg", re.IGNORECASE)
_RESULT_TEXT = re.compile(
    r"\b(?:ecg|ekg|troponin|x-?ray|mri|ct scan|echo\w*|ultrasound|usg|hba1c|creatinine|glucose|"
    r"ha?emoglobin|blood tests?|labs?|scans?|reports?|tsh|thyroglobulin|culture|urine)\b",
    re.IGNORECASE,
)
#: A section of this visit's complaint / illness whose transcript-cited result belongs under the
#: investigations (e2e r6 L3 B: "ECG is normal and the troponin is 12" under History of Illness).
_ILLNESS_TITLE = re.compile(r"\billness\b|\bcomplaints?\b|\bpresenting\b", re.IGNORECASE)
_RECORD_HOMES = (r"\bpast\b|\bsurgical\b", r"\btreatment\b.*\bhistory\b", r"\bhistory\b")


def _home(plan: NotePlanV1, keys: Sequence[str], patterns: Sequence[str]) -> str | None:
    for pattern in patterns:
        for key in keys:
            if re.search(pattern, plan.heading_title(key), re.IGNORECASE):
                return key
    return None


def _kind_home(plan: NotePlanV1, kind: str, keys: Sequence[str]) -> str | None:
    fact = CriticalFact(fact_id="x", encounter_seq=0, key=kind, kind=kind)
    return _gap_section(plan, fact, list(keys), {})


_LEADS = re.compile(
    r"(?:earlier record|from the clinic record|encounter \d+)\s*(?:\([^)]*\))?\s*:\s*",
    re.IGNORECASE,
)


def _states(body: str, text: str) -> bool:
    """``body`` already states ``text``: verbatim, or every number and three quarters of its words
    (a record's or an encounter's label, and dates, are not what it states)."""
    if _key(text) in {_key(s.text) for s in _sentences(body)}:
        return True

    def _said(source: str) -> list[str]:
        return _restating_tokens(_LINE_DATE.sub(" ", _LEADS.sub(" ", source)))

    tokens = _said(text)
    return bool(tokens) and _Vocab(_said(body)).covers(tokens)


def _rehome(plan: NotePlanV1, out: dict[str, str], keys: Sequence[str]) -> None:
    """Item 6 — an allergy or an earlier record under the consent / education section, and a
    result under the examination, are moved to the template's section for them (written once)."""
    moves: list[tuple[str, str, str, bool]] = []  # (from, to, sentence, first)
    for key in keys:
        title = plan.heading_title(key)
        consent = bool(_CONSENT_TITLE.search(title))
        exam = bool(_EXAM_TITLE.search(title)) and not _PAST_TITLE.search(title)
        illness = bool(_ILLNESS_TITLE.search(title)) and not _PAST_TITLE.search(title)
        if not (consent or exam or illness) or not out.get(key, "").strip():
            continue
        others = [other for other in keys if other != key]
        record_homes = [
            other for other in others if not _FAMILY_SOCIAL_TITLE.search(plan.heading_title(other))
        ]
        for sentence in _sentences(out[key]):
            text = sentence.text
            target: str | None = None
            first = False
            if consent and _ALLERGY_TEXT.search(text) and not EARLIER_RECORD_LEAD.match(text):
                target, first = _kind_home(plan, "allergy", others), True
            elif consent and EARLIER_RECORD_LEAD.match(text):
                # TASK-1079 decision 12 — never the family's, social or personal history.
                target = _home(plan, record_homes, _RECORD_HOMES)
            elif (
                (exam or (illness and _TRANSCRIPT_LABEL.search(" ".join(_CITATION.findall(text)))))
                and _RESULT_TEXT.search(_ANY_BRACKET.sub(" ", text))
                and not _readings(_normalise(_ANY_BRACKET.sub(" ", text)))
                and not EARLIER_RECORD_LEAD.match(text)
            ):
                target = _kind_home(plan, "result", others)
            if target is not None and not _CONSENT_TITLE.search(plan.heading_title(target)):
                moves.append((key, target, text, first))
    if not moves:
        return
    for source, target, text, first in moves:
        line_count = len(out[source].split("\n"))
        kept = [s for s in _sentences(out[source]) if s.text != text]
        out[source] = _render(kept, line_count) or _NOT_DISCUSSED
        # TASK-1078 item 4 — read on what the target states of THIS visit: a clinic record naming
        # the same test ("Earlier record (2026-03-03): ECG normal, troponin 12") never stands in
        # for today's result, which was otherwise dropped from the whole note (e2e r7 L3 B).
        if _states(_current_only(out[target]), text):
            continue
        body = out[target]
        if not body.strip() or _PLACEHOLDER_TEXT.match(body):
            out[target] = text
        else:
            out[target] = f"{text}\n{body.strip()}" if first else f"{body.rstrip()}\n{text}"


#: Item 7 — a transcript line copied as a diagnosis: "Blood pressure today is one-fifty over
#: ninety-five which is high".
_DIAGNOSIS_TITLE = re.compile(r"\b(?:diagnos\w*|assessment|impression)\b", re.IGNORECASE)
_FINDING_COPY = re.compile(
    r"^(?:(?:the\s+)?patient's\s+|your\s+|the\s+)?(?P<subject>[a-z][a-z ]{2,40}?)\s+(?:today\s+)?"
    r"(?:is|are|was|were)\s+(?P<value>.+?),?\s+which\s+is\s+(?P<qual>high|low|raised|elevated|"
    r"abnormal)\s*$",
    re.IGNORECASE,
)


def _diagnosis_as_finding(body: str, texts: Mapping[str, list[str]]) -> str:
    if not body.strip():
        return body
    line_count = len(body.split("\n"))
    sentences = _sentences(body)
    changed = False
    for sentence in sentences:
        marker = _LIST_MARKER.match(sentence.text)
        head = marker.group(0) if marker else ""
        m = _CITED_TAIL.match(sentence.text[len(head) :])
        if m is None or not (copy := _FINDING_COPY.match(m.group("text").strip())):
            continue
        subject = copy.group("subject").strip().lower()
        value = copy.group("value").strip()
        if "blood pressure" in subject:
            cited = [
                row
                for body_ in _CITATION.findall(m.group("cites"))
                for label in _labels_in(body_)
                for row in texts.get(label.split()[0], ())
            ]
            found = [
                v
                for source in [value, *cited]
                for v in _readings(_normalise(_ANY_BRACKET.sub(" ", source))).get("BP", [])
            ]
            if not found:
                continue
            value = f"BP {found[0]} mmHg"
        cites = m.group("cites").strip()
        qual = copy.group("qual").capitalize()
        text = f"{qual} {subject} ({value})"
        sentence.text = f"{head}{text}{f' {cites}' if cites else ''}{m.group('tail') or '.'}"
        changed = True
    return _render(sentences, line_count) if changed else body


#: Round 13 #4 — "Hypertension (known) which is high [S9 E1]": a diagnosis with today's qualifier.
_DIAGNOSIS_WITH_QUALIFIER = re.compile(
    r"^(?P<dx>[^\[\]]+?),?\s+which\s+(?:is|was|are|were)\s+(?P<qual>high|low|raised|elevated|"
    r"abnormal|uncontrolled)\s*(?P<cites>(?:\[[^\]]*\]\s*)+)[.!]?\s*$",
    re.IGNORECASE,
)


def _known_diagnosis_apart(
    body: str,
    entries: Sequence[_Entry],
    lines: Sequence[_SpokenLine],
    texts: Mapping[str, list[str]],
    rows: Mapping[str, str],
) -> str:
    """Round 13 #4 — "Hypertension (known) which is high [S9 E1]" (e2e r13 e1, Diagnosis): the
    model joined the clinic's known diagnosis to the doctor's "which is high", spoken of today's
    reading. Two statements: the dated record's diagnosis, then today's finding from the cited line
    (with the line before it when the cited one opens with "which") — "Earlier record (2025-11-14):
    Hypertension (known). High blood pressure (BP 150/95 mmHg) [S8 E1, S9 E1]." Left as written
    when no dated record states the diagnosis or the finding cannot be read off the lines."""
    if not body.strip() or "which" not in body.lower() or not entries:
        return body
    line_count = len(body.split("\n"))
    sentences = _sentences(body)
    order = {line.label.split()[0]: at for at, line in enumerate(lines)}
    changed = False
    for sentence in sentences:
        marker = _LIST_MARKER.match(sentence.text)
        head = marker.group(0) if marker else ""
        rest = sentence.text[len(head) :]
        if lead := _RECORD_LABEL_PARTS.match(rest):
            rest = rest[lead.end() :]
        m = _DIAGNOSIS_WITH_QUALIFIER.match(rest.strip())
        if m is None:
            continue
        dx = m.group("dx").strip()
        dates = sorted({e.date for e in _record_holders(dx, entries) if e.date}, reverse=True)
        cited = [
            label
            for found in _CITATION.findall(m.group("cites"))
            for label in _labels_in(found)
            if label.split()[0] in order
        ]
        if not dates or not cited:
            continue
        wanted: set[int] = set()
        for label in cited:
            at = order[label.split()[0]]
            if re.match(r"which\b", lines[at].text) and at and lines[at - 1].seq == lines[at].seq:
                wanted.add(at - 1)
            wanted.add(at)
        picked = [lines[at].label for at in sorted(wanted)]
        # TASK-1096 P1 (D1) — this encounter's line, never a prequel sentence citing its label.
        raw = " ".join(said.rstrip(".") for label in picked if (said := _spoken_raw(rows, label)))
        statement = f"{_capitalised(raw)} [{', '.join(picked)}]."
        today = _diagnosis_as_finding(statement, texts)
        if not raw or today == statement:
            continue
        sentence.text = f"{head}Earlier record ({dates[0]}): {_closed(dx)} {today}"
        changed = True
    return _render(sentences, line_count) if changed else body


#: Item 7 — a short clinic item ("Pupils BERL", "Hypertension") is a whole line, or a heading and
#: its value on the next line, of an earlier record.
_SHORT_MAX_WORDS = 3


def _short_history(plan: NotePlanV1) -> dict[str, str | None]:
    phrases: dict[str, str | None] = {}

    def _phrase(line: str) -> str:
        return " ".join(_PLAIN_WORD.findall(_LIST_MARKER.sub("", line).lower()))

    for block in plan.blocks:
        if block.role not in ("pre_summary", "results") or not block.label.lower().startswith(
            "history"
        ):
            continue
        date: str | None = None
        previous = ""
        for line in block.content.splitlines():
            if match := _ENTRY_HEADER.match(line):
                date, previous = match.group("date"), ""
                continue
            if not line.strip():
                continue
            phrase = _phrase(line)
            for candidate in (phrase, f"{previous} {phrase}".strip()):
                if candidate and (candidate not in phrases or phrases[candidate] is None):
                    phrases[candidate] = date
            previous = phrase
    return phrases


def _label_short_history(body: str, phrases: Mapping[str, str | None], spoken: _Vocab) -> str:
    if not phrases or not body.strip():
        return body
    line_count = len(body.split("\n"))
    sentences = _sentences(body)
    changed = False
    for sentence in sentences:
        text = _LIST_MARKER.sub("", sentence.text)
        words = _PLAIN_WORD.findall(text.lower())
        if (
            not words
            or len(words) > _SHORT_MAX_WORDS
            or _CITATION.search(text)
            or text.rstrip().endswith(":")
            or _ALREADY_HISTORY.search(text)
            or _PLACEHOLDER_TEXT.match(text)
            or " ".join(words) not in phrases
            or spoken.covers(_tokens(_normalise(text)))
        ):
            continue
        date = phrases[" ".join(words)]
        sentence.text = _with_lead(sentence.text, f"Earlier record{f' ({date})' if date else ''}: ")
        changed = True
    return _render(sentences, line_count) if changed else body


_UNDATED_RECORD = re.compile(r"^(?P<lead>\s*(?:[-*•–—]+\s*)?)Earlier record:\s*", re.IGNORECASE)
_FROM_NOTE = re.compile(
    r"\s*\((?:from|per|as per)\s+(?:the\s+)?(?P<date>\d{4}-\d{2}-\d{2}|\d{1,2}/\d{1,2}/\d{4})"
    r"(?:\s+(?:note|record|visit|case sheet))?\)",
    re.IGNORECASE,
)
_DATING_SHARE = 0.5


def _stating_its_readings(text: str, entries: Sequence[_Entry]) -> Sequence[_Entry]:
    """The records that state every vital reading of ``text``, as a reading: "BP 118/78" is not "BP
    118/76, PR 78" (RHEUM), whatever numbers they share. All of them when it states no reading."""
    readings = _dated_vital_readings(_normalise(_ANY_BRACKET.sub(" ", text)))
    if not readings:
        return entries
    return [
        entry
        for entry in entries
        if all(
            _record_states_reading(entry, vital, value)
            for vital, values in readings.items()
            for value in values
        )
    ]


def _entry_date_of(text: str, entries: Sequence[_Entry]) -> str | None:
    tokens = _tokens(_normalise(_ANY_BRACKET.sub(" ", text)))
    if len(tokens) < 2:
        return None
    entries = _stating_its_readings(text, entries)
    numbers = [token for token in tokens if _NUMBER.match(token)]
    best: tuple[float, str | None] | None = None
    for entry in entries:
        if not entry.date or not all(n in entry.tokens for n in numbers):
            continue
        vocab = _Vocab(entry.tokens)
        share = sum(vocab.has(token) for token in tokens) / len(tokens)
        if share < _DATING_SHARE:
            continue
        if best is None or share > best[0]:
            best = (share, entry.date)
        elif share == best[0] and best[1] != entry.date:
            # TASK-1119 AC-5 — a tie between dates dates nothing.
            best = (share, None)
    return best[1] if best else None


#: TASK-1079 item 8 — the share of a sentence's words one dated entry, and no entry of another
#: date, must carry to date an "Earlier record:" no entry carries at :data:`_DATING_SHARE`.
_LOOSE_DATING_SHARE = 1 / 3


def _loose_entry_date(text: str, entries: Sequence[_Entry]) -> str | None:
    """TASK-1079 item 8 — an undated "Earlier record:" carries a date: the one dated entry that
    states the most of it (a third of its words at least, no tie with another date), else the
    only date the earlier records carry — TASK-1079 M4: only when every earlier record is dated
    and the sentence shares a word with it; otherwise it stays undated, never wrongly dated."""
    entries = _stating_its_readings(text, entries)
    dates = {entry.date for entry in entries if entry.date}
    undated = any(not entry.date for entry in entries)
    tokens = _tokens(_normalise(_ANY_BRACKET.sub(" ", text)))
    best: dict[str, float] = {}
    for entry in entries:
        if not entry.date or not tokens:
            continue
        vocab = _Vocab(entry.tokens)
        share = sum(vocab.has(token) for token in tokens) / len(tokens)
        best[entry.date] = max(best.get(entry.date, 0.0), share)
    ranked = sorted(best.items(), key=lambda item: item[1], reverse=True)
    if (
        ranked
        and ranked[0][1] >= _LOOSE_DATING_SHARE
        and (len(ranked) == 1 or ranked[1][1] < ranked[0][1])
    ):
        return ranked[0][0]
    if len(dates) == 1 and not undated and ranked and ranked[0][1] > 0:
        return ranked[0][0]
    return None


def _dated_records(body: str, entries: Sequence[_Entry]) -> str:
    """Item 7 — "Earlier record: …" gains the date of the clinic entry that carries it, and the
    "(from 2025-07-08 note)" form is written as the label every other record carries."""
    if not body.strip():
        return body
    line_count = len(body.split("\n"))
    sentences = _sentences(body)
    changed = False
    for sentence in sentences:
        text = sentence.text
        if note := _FROM_NOTE.search(text):
            text = text[: note.start()] + text[note.end() :]
            if (undated := _UNDATED_RECORD.match(text)) is not None:
                rest = text[undated.end() :]
                text = f"{undated.group('lead')}Earlier record ({note.group('date')}): {rest}"
            elif not _ALREADY_HISTORY.search(text):
                text = _with_lead(text, f"Earlier record ({note.group('date')}): ")
        elif (undated := _UNDATED_RECORD.match(text)) is not None:
            rest = text[undated.end() :]
            if date := _entry_date_of(rest, entries) or _loose_entry_date(rest, entries):
                text = f"{undated.group('lead')}Earlier record ({date}): {rest}"
        if text != sentence.text:
            sentence.text = text
            changed = True
    return _render(sentences, line_count) if changed else body


#: TASK-1078 item 6 — sections whose copy of another section's sentence is the one to drop, and
#: where the sentence's home is: the follow-up / plan for an education copy, the medications for a
#: treatment-history copy (e2e r7 L3 B: the dose changes in both, the follow-up in three).
_COPY_HOMES: tuple[tuple[re.Pattern[str], tuple[str, ...]], ...] = (
    (_CONSENT_TITLE, (r"\bfollow", r"\bplan\b(?!.*\bprevious)")),
    (
        re.compile(r"\btreatment\b.*\bhistory\b|\bhistory\b.*\btreatment\b", re.I),
        (r"\bmedications?\b",),
    ),
)


def _without_copies(plan: NotePlanV1, out: dict[str, str], keys: Sequence[str]) -> None:
    """TASK-1078 item 6 — a sentence an education / consent or treatment-history section copies
    from its home section (the same statement, per :func:`_repeat_key`) is written once, there."""
    for key in keys:
        title = plan.heading_title(key)
        for section, patterns in _COPY_HOMES:
            if not section.search(title):
                continue
            homes = [
                other
                for pattern in patterns
                for other in keys
                if other != key
                and re.search(pattern, plan.heading_title(other), re.IGNORECASE)
                and not section.search(plan.heading_title(other))
            ]
            stated = {_repeat_key(s.text) for home in homes for s in _sentences(out.get(home, ""))}
            if not stated or not out.get(key, "").strip():
                continue
            line_count = len(out[key].split("\n"))
            sentences = _sentences(out[key])
            kept = [
                s for s in sentences if not (_eligible(s.text) and _repeat_key(s.text) in stated)
            ]
            if len(kept) != len(sentences):
                out[key] = _render(kept, line_count) or _NOT_DISCUSSED


_HPI_TITLE = re.compile(r"\bhistory of (?:the )?(?:present(?:ing)? )?illness\b|\bhpi\b", re.I)
_COMPLAINT_TITLE = re.compile(r"\bcomplaints?\b", re.IGNORECASE)


# --- TASK-1079 (e2e r8) ---------------------------------------------------------------------------
# The note structure (the document template's sections, headings and order) is owner-frozen: each
# rule rewrites, labels, moves or drops text between the sections the template already has.

#: Item 1 — a model's remark about its own draft, bracketed: "(Note: The draft stated 100/80 …)".
#: TASK-1079 H3 — taken out only when its body is such a remark (:data:`_MODEL_NOTE_WORDS`): a
#: clinical "(Note: patient reports GI upset)" is note text.
_MODEL_NOTE_BRACKET = re.compile(
    r"[ \t]*[(\[]\s*(?:note|n\.?\s?b\.?|editor['’]?s?\s+note)\s*[:\-–—]\s*"
    r"(?P<body>[^()\[\]\n]*(?:\([^()\n]*\)[^()\[\]\n]*)*)[)\]]",
    re.IGNORECASE,
)
#: Item 1 — the same remark as its own sentence ("Note: The draft stated …; corrected to …"): a
#: "Note:" lead AND a reference to the draft or its sources, citing no transcript line. A clinical
#: "Note: …" stays.
_MODEL_NOTE_LEAD = re.compile(r"^\s*(?:[-*•–—]+\s*)?(?:note|n\.?\s?b\.?)\s*[:\-–—]\s*", re.I)
#: TASK-1079 H3 — meta references only: the draft, the transcript, the ledger, the model, a
#: discrepancy, the instructions / directives the model was given. "repair", "corrected" and
#: "instructions" alone are clinical ("hernia repair", "hypokalaemia corrected", "dietary
#: instructions given"); "advance directive" is clinical too.
_MODEL_NOTE_WORDS = re.compile(
    r"\b(?:drafts?|drafted|transcripts?|ledger|discrepanc(?:y|ies))\b"
    r"|\bthe\s+(?:model|directives?)\b"
    r"|\b(?:the|my|these|your)\s+instructions\s+(?:say|said|state|stated|ask|asked|require|"
    r"required)\b"
    r"|\b(?:per|following|according\s+to)\s+(?:the\s+)?(?:instructions|directives?)\b",
    re.IGNORECASE,
)


def _emptied(body: str, kept: Sequence[_Sentence]) -> set[int]:
    """TASK-1079 L4 — the lines of ``body`` a rule emptied: written before, nothing kept now. An
    original blank line is not one, so it stays."""
    return {i for i, line in enumerate(body.split("\n")) if line.strip()} - {s.line for s in kept}


def _without_model_notes(body: str) -> str:
    """Item 1 — a model's note about its draft is not note text."""
    if not body.strip():
        return body

    def _bracket(match: re.Match[str]) -> str:
        return "" if _MODEL_NOTE_WORDS.search(match.group("body")) else match.group(0)

    out = _MODEL_NOTE_BRACKET.sub(_bracket, body)
    line_count = len(out.split("\n"))
    sentences = _sentences(out)
    kept = [
        s
        for s in sentences
        if not (
            _MODEL_NOTE_LEAD.match(s.text)
            and _MODEL_NOTE_WORDS.search(s.text)
            and not _TRANSCRIPT_LABEL.search(" ".join(_CITATION.findall(s.text)))
        )
    ]
    if len(kept) == len(sentences) and out == body:
        return body
    if len(kept) != len(sentences) or out != body:
        out = _render(kept, line_count, emptied=_emptied(body, kept))
    out = re.sub(r"[ \t]+([.,;:!?])", r"\1", out)
    return out.strip() or _NOT_DISCUSSED


#: Item 3 — transcript labels written as text, not as a citation ("… S11 E1, S23 E1"): only the
#: encounter-tagged form, so "S1 S2 heard" (heart sounds) is never read as one.
_BARE_RUN = re.compile(
    r"\[[^\]]*\]|(?<![\w/-])(?P<run>[SA]\d+\s+E\d+(?:\s*,\s*[SA]\d+\s+E\d+)*)(?![\w/-])"
)
#: Item 3 — a greeting, a thank-you or a goodbye: what was said, never what the note records.
_GREETING = re.compile(
    r"^(?:good\s+(?:morning|afternoon|evening|day|night)|hello|hi|hey|namaste|namaskaram|"
    r"welcome|thank\s*you(?:\s+very\s+much)?|thanks|bye|good\s*bye|take\s+care|see\s+you)"
    r"(?:\s+(?:doctor|doc|sir|madam|ma['’]?am|everyone|all|there))?$",
    re.IGNORECASE,
)


def _bracketed_bare_labels(body: str) -> str:
    """Item 3 — "… daily S13 E1." → "… daily [S13 E1].": a label is a citation, never text."""

    def _run(match: re.Match[str]) -> str:
        run = match.group("run")
        if run is None:
            return match.group(0)
        return "[" + ", ".join(part.strip() for part in run.split(",")) + "]"

    return _BARE_RUN.sub(_run, body)


def _without_greetings(body: str) -> str:
    """Item 3 — a sentence that is only a greeting (its citations aside) is not content."""
    if not body.strip():
        return body
    line_count = len(body.split("\n"))
    sentences = _sentences(body)
    kept = [
        s
        for s in sentences
        if not _GREETING.match(
            re.sub(r"\s+", " ", _CITATION.sub(" ", _LIST_MARKER.sub("", s.text)))
            .strip()
            .strip(".,;:!? ")
        )
    ]
    if len(kept) == len(sentences):
        return body
    return _render(kept, line_count, emptied=_emptied(body, kept)) or _NOT_DISCUSSED


#: Round 9 D1 — a ledger row's id and kind copied as note text: "E1-F6 order: …".
_LEDGER_PREFIX = re.compile(r"^E\d+-F\d+(?:\s+[a-z][a-z_]*)?\s*:\s*")
#: Citations a sentence opens with ("[S10 E1] Sending for …"): written at its end instead.
_LEAD_CITES = re.compile(r"^(?P<cites>(?:\[[^\]]*\]\s*)+)")
#: A citation written after the sentence's stop ("… now. [S10 E1]"): the stop goes after it.
_CITES_AFTER_STOP = re.compile(r"(?P<stop>[.!?])(?P<cites>(?:[ \t]*\[[^\]]*\])+)(?=\s|$)")
_FACT_TOKEN_TEXT = re.compile(r"(?<![\w-])E\d+-F\d+(?![\w-])")


def _cites_a_source(cites: str) -> bool:
    return any(
        _SOURCE_LABEL.search(body) or _FACT_TOKEN_TEXT.search(body)
        for body in _CITATION.findall(cites)
    )


def _without_ledger_prefixes(body: str) -> str:
    """Round 9 D1 — "[S10 E1] E1-F6 order: Sending for a troponin blood test now. [S10 E1]" (e2e
    r9, every encounter-2 version): the ledger row's ``E<n>-F<n> <kind>:`` is not note text, and
    a citation is written at the end of its sentence, once — "Sending for a troponin blood test
    now [S10 E1]." A ledger id inside a citation bracket stays a citation."""
    if not body.strip():
        return body
    out = _CITES_AFTER_STOP.sub(
        lambda m: (
            f" {m.group('cites').strip()}{m.group('stop')}"
            if _cites_a_source(m.group("cites"))
            else m.group(0)
        ),
        body,
    )
    line_count = len(out.split("\n"))
    sentences = _sentences(out)
    changed = out != body
    for sentence in sentences:
        marker = _LIST_MARKER.match(sentence.text)
        head = marker.group(0) if marker else ""
        rest = sentence.text[len(head) :]
        lead = _LEAD_CITES.match(rest)
        lead_labels: list[str] = []
        if lead and _cites_a_source(lead.group("cites")):
            lead_labels = _labels(lead.group("cites"))
            rest = rest[lead.end() :]
        prefix = _LEDGER_PREFIX.match(rest)
        if prefix:
            rest = rest[prefix.end() :]
        if (not lead_labels and not prefix) or not rest.strip():
            continue
        rest = f"{rest[0].upper()}{rest[1:]}"
        if lead_labels:
            tail = _CITED_TAIL.match(rest)
            if tail is not None:
                rest = _with_labels(
                    tail.group("text"),
                    [*_labels(tail.group("cites")), *lead_labels],
                    tail.group("tail") or ".",
                )
        sentence.text = f"{head}{rest}"
        changed = True
    out = _render(sentences, line_count) if changed else body
    return _without_inline_ledger_prefixes(out)


#: Round 17 F2 — a ledger row's ``E<n>-F<n> <kind>:`` where no sentence starts (e2e r16 v1: "E1-F24
#: plan: …" after an encounter lead, a ";" or a ", and"); its kind may be capitalised ("Plan:").
_INLINE_LEDGER_PREFIX = re.compile(r"(?<![\w\[-])E\d+-F\d+(?:[ \t]+[A-Za-z][a-z_]*)?[ \t]*:[ \t]*")
_SENTENCE_START = re.compile(r"(?:^|[.!?:][ \t]+|\n)(?:[ \t]*(?:[-*•–—]+|\d+[.)])[ \t]+)?$")


def _without_inline_ledger_prefixes(body: str) -> str:
    """The ledger row prefixes left anywhere outside a citation bracket; the text after one that
    starts a sentence starts with a capital."""
    if not _INLINE_LEDGER_PREFIX.search(body):
        return body
    parts: list[str] = []
    at = 0
    for bracket in _CITATION.finditer(body):
        parts.append(_strip_inline_prefixes(body[at : bracket.start()], "".join(parts)))
        parts.append(bracket.group(0))
        at = bracket.end()
    parts.append(_strip_inline_prefixes(body[at:], "".join(parts)))
    return "".join(parts)


def _strip_inline_prefixes(text: str, before: str) -> str:
    out = ""
    at = 0
    for m in _INLINE_LEDGER_PREFIX.finditer(text):
        out += text[at : m.start()]
        at = m.end()
        if at < len(text) and _SENTENCE_START.search(before + out):
            text = f"{text[:at]}{text[at].upper()}{text[at + 1 :]}"
    return out + text[at:]


#: Item 4 — LaTeX as plain text: "$0.81 \text{ mg/dL}$" → "0.81 mg/dL". The "\t" of "\text" is
#: often read as a TAB, or dropped ("ext{"), on its way here.
_LATEX_TEXT = re.compile(
    r"(?:\\|\t)?(?<![A-Za-z])(?:text|textrm|mathrm|mbox|rm|ext)\s*\{(?P<body>[^{}]*)\}"
)
_LATEX_FRAC = re.compile(r"\\frac\s*\{(?P<a>[^{}]*)\}\s*\{(?P<b>[^{}]*)\}")
_LATEX_REPLACEMENTS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"\\%"), "%"),
    (re.compile(r"\\cdot\b"), "·"),
    (re.compile(r"\^\{?2\}?(?![\d}])"), "²"),
    (re.compile(r"\^\{?3\}?(?![\d}])"), "³"),
    (re.compile(r"\\[,;:! ]"), " "),
)
#: A math span: "$…$" with no space just inside either "$" (so "$5 and $10" is money), or "\(…\)".
_MATH_SPAN = re.compile(r"\$(?=\S)(?P<a>[^$\n]{1,80}?)(?<=\S)\$|\\\((?P<b>[^\n]{1,80}?)\\\)")
#: TASK-1079 L4 — a "$…$" body is math only when it carries markup: a command ("\text", or its
#: "\t" read as a TAB), "^", "_" or "{". "$5-$10" is money.
_MATH_BODY = re.compile(r"[\\\t^_{]")


def _plain_commands(text: str) -> str:
    def _text(m: re.Match[str]) -> str:
        body = m.group("body")
        # "0.81 \text{ mg/dL}" → "0.81 mg/dL": the brace's leading space is not written twice.
        return body.lstrip() if m.start() and text[m.start() - 1] in " \t" else body

    out = _LATEX_TEXT.sub(_text, text)
    out = _LATEX_FRAC.sub(lambda m: f"{m.group('a')}/{m.group('b')}", out)
    for pattern, plain in _LATEX_REPLACEMENTS:
        out = pattern.sub(plain, out)
    return out


def _plain_latex(text: str) -> str:
    """LaTeX as plain text; the spacing outside a math span is the note's own and stays."""

    def _span(m: re.Match[str]) -> str:
        if m.group("a") is not None and not _MATH_BODY.search(m.group("a")):
            return m.group(0)
        body = m.group("a") if m.group("a") is not None else m.group("b")
        return re.sub(r"[ \t]{2,}", " ", _plain_commands(body).replace("\t", " ")).strip()

    out: list[str] = []
    at = 0
    for m in _MATH_SPAN.finditer(text):
        out.append(_plain_commands(text[at : m.start()]))
        out.append(_span(m))
        at = m.end()
    out.append(_plain_commands(text[at:]))
    return "".join(out)


#: Item 2 — a sentence about the note's own inputs, not the patient: "Current vitals are not
#: specified for this consultation", "No vitals were recorded in this consultation".
_NO_VITALS_SENTENCE = re.compile(
    r"^(?:the\s+)?(?:(?:current|today['’]?s|present)\s+)?(?:vitals?|vital signs)\s+"
    r"(?:are|were|was|is|have\s+been|has\s+been)\s+not\s+(?:specified|stated|recorded|documented|"
    r"provided|mentioned|available|reported|given|discussed)"
    r"(?:\s+(?:for|in|during|at)\s+this\s+(?:consultation|visit|encounter))?\s*[.!]?$"
    r"|^no\s+(?:current\s+)?(?:vitals?|vital signs)\s+(?:were\s+|was\s+|are\s+)?(?:specified|"
    r"stated|recorded|documented|provided|mentioned|reported|given|available)"
    r"(?:\s+(?:for|in|during|at)\s+this\s+(?:consultation|visit|encounter))?\s*[.!]?$",
    re.IGNORECASE,
)


def _without_meta_rows(body: str) -> str:
    """Item 2 — the composed "Vitals stated in this consultation:" lead is not written (its
    readings are), and a sentence saying the inputs state no vitals is not note text."""
    if not body.strip():
        return body
    line_count = len(body.split("\n"))
    kept: list[_Sentence] = []
    changed = False
    for sentence in _sentences(body):
        marker = _LIST_MARKER.match(sentence.text)
        head = marker.group(0) if marker else ""
        text = sentence.text[len(head) :]
        if _NO_VITALS_SENTENCE.match(text.strip()):
            changed = True
            continue
        if lead := _VITALS_LEAD.match(text):
            rest = text[lead.end() :].strip()
            changed = True
            if not rest or _PLACEHOLDER_TEXT.match(rest):
                continue
            sentence.text = f"{head}{rest[0].upper()}{rest[1:]}"
        kept.append(sentence)
    if not changed:
        return body
    return _render(kept, line_count, emptied=_emptied(body, kept)) or _NOT_DISCUSSED


#: Item 8 — every clinic label is "Earlier record (<date>)": "From the clinic record (…):",
#: "Clinic record:", "Per the previous records:" are the old spellings of it.
_OLD_RECORD_LEAD = re.compile(
    r"^(?P<marker>\s*(?:[-*•–—]+\s*)?)(?:(?:from|per|as\s+per)\s+)?(?:the\s+)?"
    r"(?:clinic(?:'s)?|previous|prior)\s+(?:records?|notes?|case\s+sheets?)\s*"
    r"(?:\((?P<date>[^)]*)\))?\s*:\s*",
    re.IGNORECASE,
)


def _one_record_label(body: str) -> str:
    """Item 8 — the old clinic-record spellings written as "Earlier record (<date>):"."""
    if not body.strip():
        return body
    line_count = len(body.split("\n"))
    sentences = _sentences(body)
    changed = False
    for sentence in sentences:
        if m := _OLD_RECORD_LEAD.match(sentence.text):
            date = m.group("date")
            label = f"{m.group('marker')}Earlier record{f' ({date})' if date else ''}: "
            sentence.text = label + sentence.text[m.end() :]
            changed = True
    return _render(sentences, line_count) if changed else body


#: Round 9 D4 — "Previous record noted …": a record named by a verb, not by the label.
_RECORD_VERB_LEAD = re.compile(
    r"^(?P<marker>\s*(?:[-*•–—]+\s*)?)(?:the\s+)?(?:previous|prior|earlier|past|old|clinic(?:'s)?)"
    r"\s+(?:clinic\s+)?(?:records?|notes?|case\s+sheets?|visits?)\s+(?:noted|notes?|showed|shows?|"
    r"mentioned|mentions?|stated|states?|documented|documents?|recorded|reported|reports?|"
    r"indicated|indicates?|described|describes?)(?:\s+that)?\s+(?=\S)",
    re.IGNORECASE,
)


def _record_verb_label(body: str, entries: Sequence[_Entry]) -> str:
    """Round 9 D4 — "Previous record noted occasional dizziness with neurological exam within
    normal limits and advice for MRI Brain." (e2e r9 e1, History of Illness): a sentence that
    names a record by a verb, and that a dated clinic record carries, is that record's —
    "Earlier record (2026-03-03): Occasional dizziness …". One no dated record carries is left as
    written (never wrongly dated)."""
    if not body.strip() or not entries:
        return body
    line_count = len(body.split("\n"))
    sentences = _sentences(body)
    changed = False
    for sentence in sentences:
        m = _RECORD_VERB_LEAD.match(sentence.text)
        if m is None:
            continue
        rest = sentence.text[m.end() :]
        date = _entry_date_of(rest, entries)
        if not date:
            continue
        sentence.text = f"{m.group('marker')}Earlier record ({date}): {rest[0].upper()}{rest[1:]}"
        changed = True
    return _render(sentences, line_count) if changed else body


#: Item 8 — "Clinic vitals: …" / "Vitals from the clinic: …": a clinic reading's own lead.
_CLINIC_VITALS_LEAD = re.compile(
    r"^(?P<marker>\s*(?:[-*•–—]+\s*)?)(?:(?:clinic|previous|prior|earlier|recorded)\s+"
    r"(?:vitals?|vital signs)|(?:vitals?|vital signs)\s+(?:from|per|at)\s+(?:the\s+)?clinic"
    r"(?:\s+records?)?)\s*(?:\((?P<date>[^)]*)\))?\s*:\s*",
    re.IGNORECASE,
)
_RECORD_OR_ENCOUNTER_LEAD = re.compile(
    r"^(?P<marker>\s*(?:[-*•–—]+\s*)?)(?P<label>(?:earlier record|encounter \d+)"
    r"(?:\s*\([^)]*\))?)\s*:\s*",
    re.IGNORECASE,
)


#: TASK-1079 L1 — a target, not a reading: "Target BP 130/80", "Goal BP below 140/90".
_TARGET_WORDING = re.compile(r"\b(?:targets?|goals?|aim(?:ing|s)?\s+(?:for|at))\b", re.I)
#: TASK-1079 L1 — a plan / assessment section states what is intended or concluded: a reading in it
#: is relabelled only when the sentence itself says it is the clinic's ("Clinic vitals: …").
_PLAN_OR_ASSESSMENT_TITLE = re.compile(
    r"\b(?:plan|assessment|impression|management|follow[- ]?up)\b", re.IGNORECASE
)


def _label_clinic_vitals(
    body: str,
    entries: Sequence[_Entry],
    spoken: tuple[str, frozenset[str]],
    *,
    led_only: bool = False,
    current: Collection[str] = frozenset(),
) -> str:
    """Item 8 — a clinic reading is the dated earlier record's, in every section: a sentence that
    cites no transcript line and is led "Clinic vitals:", or every reading of which an earlier
    record states and no encounter does, is ``Earlier record (<date>): …``. TASK-1079 L1 — never a
    target / goal, and with ``led_only`` (a plan / assessment section) only a led sentence."""
    if not entries or not body.strip():
        return body
    line_count = len(body.split("\n"))
    sentences = _sentences(body)
    changed = False
    for sentence in sentences:
        cites = " ".join(_CITATION.findall(sentence.text))
        if _TRANSCRIPT_LABEL.search(cites) or _RECORD_OR_ENCOUNTER_LEAD.match(sentence.text):
            continue
        lead = _CLINIC_VITALS_LEAD.match(sentence.text)
        # TASK-1119 AC-2 — a sentence citing this visit's results never gains the label, led or not
        # (:func:`_checked_record_labels` took it off, and this step used to put it back).
        if lead is None and _cited_result_labels(sentence.text) & set(current):
            continue
        if lead is None and (
            led_only
            or _ALREADY_HISTORY.search(sentence.text)
            or _TARGET_WORDING.search(sentence.text)
        ):
            continue
        if lead is not None:
            head, rest = lead.group("marker"), sentence.text[lead.end() :]
            # Round 10 #2 — "Clinic vitals: … [R1]" citing THIS visit's results (the open's
            # vitals) is today's reading: its lead goes, it is never an earlier record.
            if rest.strip() and _cited_result_labels(sentence.text) & set(current):
                sentence.text = f"{head}{rest[0].upper()}{rest[1:]}"
                changed = True
                continue
        else:
            marker = _LIST_MARKER.match(sentence.text)
            head = marker.group(0) if marker else ""
            rest = sentence.text[len(head) :]
        if not rest.strip():
            continue
        readings = _dated_vital_readings(_normalise(_ANY_BRACKET.sub(" ", rest)))
        dates: list[str] = []
        today = found = unheld = False
        for vital, values in readings.items():
            for value in values:
                if _value_in(spoken[0], value):
                    today = True
                    continue
                # TASK-1119 AC-4 — the date comes only from a record stating this vital at this value.
                holder = next((e for e in entries if _record_states_reading(e, vital, value)), None)
                if holder is None:
                    unheld = True
                    continue
                found = True
                if holder.date and holder.date not in dates:
                    dates.append(holder.date)
        if lead is None and (today or not found or unheld):
            continue
        if lead is not None and lead.group("date"):
            dated = f" ({lead.group('date')})"
        else:
            dated = f" ({', '.join(sorted(dates, reverse=True))})" if dates else ""
        sentence.text = f"{head}Earlier record{dated}: {rest[0].upper()}{rest[1:]}"
        changed = True
    return _render(sentences, line_count) if changed else body


#: Item 9 — where an earlier record under the current examination is written instead: a
#: comparison section for a reading, else the past history (never the illness, the consent or an
#: examination of this visit).
_READING_RECORD_HOMES = (
    r"\bcompared\b",
    r"\bpast\b|\bsurgical\b",
    r"\btreatment\b.*\bhistory\b",
    r"\bhistory\b",
)
_ITEM_RECORD_HOMES = (
    r"\bpast\b|\bsurgical\b",
    r"\bcompared\b",
    r"\btreatment\b.*\bhistory\b",
    r"\bhistory\b",
)

#: Round 13 #1 — a clinic condition or medicine: the past history, else the treatment history.
_CONDITION_RECORD_HOMES = (
    r"\bpast\b|\bsurgical\b",
    r"\btreatment\b.*\bhistory\b",
    r"\bhistory\b",
)


_FAMILY_SOCIAL_TITLE = re.compile(r"\b(?:family|social|personal)\b", re.IGNORECASE)


def _current_exam(title: str) -> bool:
    return bool(_EXAM_TITLE.search(title)) and not _PAST_TITLE.search(title)


def _earlier_out_of_exam(plan: NotePlanV1, out: dict[str, str], keys: Sequence[str]) -> None:
    """Item 9 — the current examination states this consultation's findings only: an earlier
    record under it moves to the template's section for it (written once); with no such section
    it stays, labelled."""
    for key in keys:
        if not _current_exam(plan.heading_title(key)) or not out.get(key, "").strip():
            continue
        homes = [
            other
            for other in keys
            if other != key
            and not _HPI_TITLE.search(plan.heading_title(other))
            and not _CONSENT_TITLE.search(plan.heading_title(other))
            and not _current_exam(plan.heading_title(other))
            # TASK-1079 L2 — a reading or a clinic item is never the family's or social history.
            and not _FAMILY_SOCIAL_TITLE.search(plan.heading_title(other))
        ]
        moved: list[tuple[str, str]] = []
        for sentence in _sentences(out[key]):
            if not EARLIER_RECORD_LEAD.match(sentence.text):
                continue
            plain = _ANY_BRACKET.sub(" ", sentence.text)
            reading = bool(_dated_vital_readings(_normalise(plain)))
            # Round 13 #1 — a comparison section takes a reading or a result only: a clinic
            # condition or medicine on a revisit template (no past-history heading) belongs under
            # the treatment history, never "Investigations Compared" (e2e r13).
            patterns = (
                _READING_RECORD_HOMES
                if reading
                else _ITEM_RECORD_HOMES if _RESULT_TEXT.search(plain) else _CONDITION_RECORD_HOMES
            )
            target = _home(plan, homes, patterns)
            if target is not None:
                moved.append((sentence.text, target))
        if not moved:
            continue
        gone = {text for text, _ in moved}
        line_count = len(out[key].split("\n"))
        kept = [s for s in _sentences(out[key]) if s.text not in gone]
        out[key] = _render(kept, line_count, emptied=_emptied(out[key], kept)) or _NOT_DISCUSSED
        for text, target in moved:
            body = out.get(target, "")
            if body.strip() and _states(body, text):
                continue
            out[target] = (
                text
                if not body.strip() or _PLACEHOLDER_TEXT.match(body)
                else f"{body.rstrip()}\n{text}"
            )


#: Round 11 d — a transcript line the patient spoke.
_PATIENT_LINE = re.compile(r"^\s*\[[SA]\d+[^\]]*\bpatient\b", re.IGNORECASE)
#: What an examination finds: a sign, a manoeuvre, a reading.
_EXAM_VOCAB = re.compile(
    r"\b(?:auscult\w*|palpat\w*|percuss\w*|inspect\w*|tender\w*|guarding|murmurs?|crepitations?|"
    r"crackles|wheez\w*|rhonchi|oedema|edema|pallor|icterus|cyanosis|clubbing|lymphadenopathy|"
    r"pulses?|heart sounds?|breath sounds?|air entry|chest (?:is )?clear|reflex\w*|pupils?|"
    r"power|tone|gait|abdomen|soft|distended|swelling|rash|bp|blood pressure|pressure|"
    r"temperature|temp|spo2|saturation|heart rate|respiratory rate|weight|height|bmi|mmhg|bpm)\b",
    re.IGNORECASE,
)
#: "Examination noted that …", "On examination, …" — the lead a model writes before a statement.
_EXAM_LEAD = re.compile(
    r"^(?:on\s+)?(?:clinical\s+)?(?:examination|exam)\s*(?:(?:noted|notes|showed|shows|revealed|"
    r"reveals|found)\s*(?:that\s+)?|[:,\-–—]\s*)",
    re.IGNORECASE,
)


def _symptom_out_of_exam(
    plan: NotePlanV1, out: dict[str, str], keys: Sequence[str], texts: Mapping[str, list[str]]
) -> None:
    """Round 11 d — "Examination noted that tightness is a bit better today [S15 E2]." under the
    current examination (e2e r11 v1): a sentence citing only lines the PATIENT spoke and naming
    no sign, manoeuvre or reading is what the patient reports, not a finding. It moves — its
    "Examination noted that" lead off — to the template's complaint section, else the history of
    illness, else the new-findings section (written once; dropped when that section states it)."""
    complaint = next(
        (
            k
            for k in keys
            if _COMPLAINT_TITLE.search(plan.heading_title(k))
            and not _PAST_TITLE.search(plan.heading_title(k))
        ),
        None,
    )
    illness = next((k for k in keys if _HPI_TITLE.search(plan.heading_title(k))), None)
    findings = next(
        (
            k
            for k in keys
            if re.search(r"\bfindings?\b", plan.heading_title(k), re.IGNORECASE)
            and not _current_exam(plan.heading_title(k))
            and not _PAST_TITLE.search(plan.heading_title(k))
        ),
        None,
    )
    home = next((k for k in (complaint, illness, findings) if k is not None), None)
    if home is None:
        return
    for key in keys:
        if key == home or not _current_exam(plan.heading_title(key)):
            continue
        if not out.get(key, "").strip():
            continue
        moves: list[tuple[str, str]] = []  # (sentence as written, as moved)
        for sentence in _sentences(out[key]):
            text = sentence.text
            if EARLIER_RECORD_LEAD.match(text) or _RECORD_OR_ENCOUNTER_LEAD.match(text):
                continue
            labels = [
                label.split()[0] for body in _CITATION.findall(text) for label in _labels_in(body)
            ]
            if not labels or not all(
                rows and all(_PATIENT_LINE.match(row) for row in rows)
                for rows in (texts.get(label, ()) for label in labels)
            ):
                continue
            bare = _ANY_BRACKET.sub(" ", _EXAM_LEAD.sub("", text))
            prose = _normalise(bare)
            if _EXAM_VOCAB.search(bare) or _readings(prose) or _BP_VALUE.search(prose):
                continue
            moves.append((text, _capitalised(_EXAM_LEAD.sub("", text.lstrip()))))
        if not moves:
            continue
        gone = {text for text, _ in moves}
        line_count = len(out[key].split("\n"))
        kept = [s for s in _sentences(out[key]) if s.text not in gone]
        out[key] = _render(kept, line_count, emptied=_emptied(out[key], kept)) or _NOT_DISCUSSED
        for _, moved in moves:
            body = out.get(home, "")
            if body.strip() and not _PLACEHOLDER_TEXT.match(body) and _states(body, moved):
                continue
            out[home] = (
                moved
                if not body.strip() or _PLACEHOLDER_TEXT.match(body)
                else f"{body.rstrip()}\n{moved}"
            )


_INVESTIGATIONS_TITLE = re.compile(r"\binvestigations?\b|\bresults?\b|\blabs?\b", re.IGNORECASE)
#: Round 9 D7 — the patient's own account: "Patient reports …", "complains of …", "has had …".
_COMPLAINT_CUE = re.compile(
    r"\b(?:reports?|reported|complains?|complained|complaining|presents?|presented|presenting|"
    r"c/o|has had|had)\b",
    re.IGNORECASE,
)

_REPORTS_VERB = re.compile(
    r"\b(?:the\s+)?(?:patient|he|she|they|who)\s+(?:reports?|reported)\b|^\s*reports?\b", re.I
)


def _complaint_out_of_investigations(
    plan: NotePlanV1, out: dict[str, str], keys: Sequence[str]
) -> None:
    """Round 9 D7 — "Patient reports chest tightness for two days … [S2 E1]." under Investigations
    (e2e r9 e1, e2 v1/v3; "Encounter 1 (…): Patient reports …" on the revisit): a transcript-cited
    sentence of the investigations that names no test, result or reading and is the patient's
    complaint goes when another section states it, else moves to the history of illness — else
    the complaint section — of the template (written once)."""
    illness = next((k for k in keys if _HPI_TITLE.search(plan.heading_title(k))), None)
    complaint = next(
        (
            k
            for k in keys
            if _COMPLAINT_TITLE.search(plan.heading_title(k))
            and not _PAST_TITLE.search(plan.heading_title(k))
        ),
        None,
    )
    for key in keys:
        title = plan.heading_title(key)
        if not _INVESTIGATIONS_TITLE.search(title) or _PAST_TITLE.search(title):
            continue
        if not out.get(key, "").strip():
            continue
        others = [other for other in keys if other != key and out.get(other, "").strip()]
        home = next((k for k in (illness, complaint) if k is not None and k != key), None)
        moves: list[tuple[str, str | None]] = []  # (sentence, target; None = dropped)
        for sentence in _sentences(out[key]):
            text = sentence.text
            if EARLIER_RECORD_LEAD.match(text):
                continue
            if not _TRANSCRIPT_LABEL.search(" ".join(_CITATION.findall(text))):
                continue
            lead = _RECORD_OR_ENCOUNTER_LEAD.match(text)
            bare = _ANY_BRACKET.sub(" ", text[lead.end() :] if lead else text)
            prose = _normalise(bare)
            # "Patient reports …" is the verb, not a test's report.
            named = _REPORTS_VERB.sub(" ", bare)
            if _RESULT_TEXT.search(named) or _readings(prose) or _BP_VALUE.search(prose):
                continue
            homes = [k for k in (illness, complaint) if k is not None and k != key]
            if not _COMPLAINT_CUE.search(bare) and not any(
                _states(out.get(k, ""), text) for k in homes
            ):
                continue
            if any(_states(out[other], text) for other in others):
                moves.append((text, None))
            elif home is not None:
                moves.append((text, home))
        if not moves:
            continue
        gone = {text for text, _ in moves}
        line_count = len(out[key].split("\n"))
        kept = [s for s in _sentences(out[key]) if s.text not in gone]
        out[key] = _render(kept, line_count, emptied=_emptied(out[key], kept)) or _NOT_DISCUSSED
        for text, target in moves:
            if target is None:
                continue
            body = out.get(target, "")
            out[target] = (
                text
                if not body.strip() or _PLACEHOLDER_TEXT.match(body)
                else f"{body.rstrip()}\n{text}"
            )


def _illness_without_complaint_copies(
    plan: NotePlanV1, out: dict[str, str], keys: Sequence[str]
) -> None:
    """Item 5 — the history of illness does not repeat the presenting complaint verbatim: a copy
    of a complaint sentence goes. Owner decision 8 (round 9 D6): also when the illness states
    nothing else of this visit — its earlier-record content stays, else it is "Not discussed"."""
    illness = next((k for k in keys if _HPI_TITLE.search(plan.heading_title(k))), None)
    complaint = next(
        (
            k
            for k in keys
            if k != illness
            and _COMPLAINT_TITLE.search(plan.heading_title(k))
            and not _PAST_TITLE.search(plan.heading_title(k))
        ),
        None,
    )
    if illness is None or complaint is None or not out.get(illness, "").strip():
        return
    stated = {_repeat_key(s.text) for s in _sentences(out.get(complaint, "")) if _eligible(s.text)}
    if not stated:
        return
    sentences = _sentences(out[illness])
    copies = [s for s in sentences if _eligible(s.text) and _repeat_key(s.text) in stated]
    rest = [s for s in sentences if s not in copies]
    if not copies:
        return
    line_count = len(out[illness].split("\n"))
    out[illness] = _render(rest, line_count, emptied=_emptied(out[illness], rest)) or _NOT_DISCUSSED


def _one_reading_once(plan: NotePlanV1, out: dict[str, str], keys: Sequence[str]) -> None:
    """Round 9 D8 — "Blood pressure in Encounter 1 (…) was 150/95 mmHg [S8 E1]." under the
    investigations AND the treatment history (e2e r9 v2): the same reading sentence is written once
    — under the current examination when one carries it, else in the first section of the template
    that does. A section is never emptied by it."""
    holders: dict[str, list[str]] = {}
    for key in keys:
        for sentence in _sentences(out.get(key, "")):
            prose = _normalise(_ANY_BRACKET.sub(" ", sentence.text))
            if not _eligible(sentence.text) or not (_readings(prose) or _BP_VALUE.search(prose)):
                continue
            holders.setdefault(_repeat_key(sentence.text), [])
            if key not in holders[_repeat_key(sentence.text)]:
                holders[_repeat_key(sentence.text)].append(key)
    drop: dict[str, set[str]] = {}
    for reading, sections in holders.items():
        if len(sections) < 2:
            continue
        keep = next((k for k in sections if _current_exam(plan.heading_title(k))), sections[0])
        for key in sections:
            if key != keep:
                drop.setdefault(key, set()).add(reading)
    for key, readings in drop.items():
        sentences = _sentences(out[key])
        kept = [s for s in sentences if _repeat_key(s.text) not in readings]
        if not kept:
            continue
        line_count = len(out[key].split("\n"))
        out[key] = _render(kept, line_count, emptied=_emptied(out[key], kept))


#: Item 6 — a follow-up statement: a review, a monitoring step, or a return after an interval.
_FOLLOW_UP_TEXT = re.compile(
    r"\b(?:review\w*|follow[- ]?up|revisit|re-?check|monitor\w*|next\s+(?:visit|appointment)|"
    r"appointment)\b|\b(?:in|after)\s+(?:\d+|one|two|three|four|five|six|eight|ten|twelve|a few)"
    r"\s+(?:days?|weeks?|months?|years?)\b"
    # Round 9 D8 — a return sooner than planned: "come earlier if the chest pain gets worse".
    r"|\b(?:come|coming|return\w*)\s+(?:back\s+)?(?:earlier|sooner)\b",
    re.IGNORECASE,
)


def _plan_follow_up_once(plan: NotePlanV1, out: dict[str, str], keys: Sequence[str]) -> None:
    """Item 6 — the plan and the follow-up do not carry the same sentence: a follow-up statement
    stays under the follow-up, every other one under the plan. A section is never emptied by it."""
    follow = next((k for k in keys if re.search(r"\bfollow", plan.heading_title(k), re.I)), None)
    plan_key = next(
        (
            k
            for k in keys
            if k != follow
            and re.search(r"\bplan\b", plan.heading_title(k), re.I)
            and not re.search(r"\bprevious|\bfollow", plan.heading_title(k), re.I)
        ),
        None,
    )
    if follow is None or plan_key is None:
        return
    in_plan = {_repeat_key(s.text): s.text for s in _sentences(out.get(plan_key, ""))}
    in_follow = {_repeat_key(s.text): s.text for s in _sentences(out.get(follow, ""))}
    shared = [key for key in in_plan if key in in_follow and _eligible(in_plan[key])]
    # Round 9 D8 / owner decision 9 — "Review in four weeks [S20 E2]. Come earlier if chest pain
    # gets worse [S21 E2]." under the plan, while the follow-up states both in one sentence (e2e
    # r9 v3): a plan follow-up statement the follow-up section states, citing its lines, is the
    # follow-up's.
    follow_body = out.get(follow, "")
    follow_cited = set(_labels(follow_body))
    stated = [
        key
        for key, text in in_plan.items()
        if key not in shared and _eligible(text)
        # Round 10 #5 — a sentence carrying an order of the visit stays under the plan.
        and not _is_order(text)
        and _FOLLOW_UP_TEXT.search(_ANY_BRACKET.sub(" ", text))
        and (cited := _labels(text))
        and set(cited) <= follow_cited
        and _states(follow_body, text)
    ]
    if not shared and not stated:
        return
    drop: dict[str, set[str]] = {plan_key: set(stated), follow: set()}
    for key in shared:
        moves_out = _FOLLOW_UP_TEXT.search(in_follow[key]) and not _is_order(in_plan[key])
        drop[plan_key if moves_out else follow].add(key)
    for section, dropped in drop.items():
        if not dropped:
            continue
        sentences = _sentences(out[section])
        kept = [s for s in sentences if _repeat_key(s.text) not in dropped]
        if not kept:
            continue  # never empty a section: the copy stays
        line_count = len(out[section].split("\n"))
        out[section] = _render(kept, line_count, emptied=_emptied(out[section], kept))


#: A sentence closed by an abbreviation ("b.d.", "o.d."): its stop is kept, ";" goes after it.
_ABBREVIATION_END = re.compile(r"(?:\b[A-Za-z]\.){2,}$")


def _joined(previous: str) -> str | None:
    """TASK-1079 L3 — ``previous`` closed with ";" so the next sentence of its record block is the
    same sentence: one record, one sentence, read as the record's by every later reader. ``None``
    when it ends with "!" / "?" (the block is not merged there)."""
    text = previous.rstrip()
    if text.endswith(("!", "?")):
        return None
    if text.endswith((";", ",")):
        return text
    if text.endswith(":"):
        return text[:-1].rstrip() + ";"
    if text.endswith(".") and not _ABBREVIATION_END.search(text):
        return text[:-1] + ";"
    return text + ";"


#: TASK-1092 w5a N-R19-3 — a stray colon a merge left after a part's separator: ";: ", "; : ".
_STRAY_COLON = re.compile(r"(?P<sep>[;,])[ \t]*:[ \t]*")
#: A part's own field label: "Medications: …", "Current regimen: …".
_PART_FIELD = re.compile(r"^(?P<field>[A-Z][a-z]+(?:\s+[a-z]+)?):\s+(?=\S)")
_PART_MIN_WORDS = 2


def _one_part_per_statement(body: str) -> str:
    """TASK-1092 w5a N-R19-3 (e2e r19 rerun whole regenerate, Treatment History): "Earlier record
    (2026-06-20): Medications: Metformin 500 mg BD;: Metformin 500 mg BD for diabetes." — a merge
    of two record sentences left ";:" and the same statement twice. A colon right after a ``;`` / ``,``
    goes, and within one sentence a ``;``-part whose every word another part states (two words at
    least) goes; the part kept takes its field label ("Medications:") when it has none."""
    if not body.strip() or ";" not in body:
        return body
    line_count = len(body.split("\n"))
    sentences = _sentences(body)
    changed = False
    for sentence in sentences:
        text = _STRAY_COLON.sub(lambda m: f"{m.group('sep')} ", sentence.text)
        lead_m = _RECORD_OR_ENCOUNTER_LEAD.match(text)
        lead = lead_m.group(0) if lead_m else ""
        rest = text[len(lead) :]
        stop_m = re.search(r"[.!?]+$", rest.rstrip())
        stop = stop_m.group(0) if stop_m else ""
        core = rest.rstrip()[: stop_m.start()] if stop_m else rest.rstrip()
        parts = [part.strip() for part in _PART_STOP.split(core) if part.strip()]
        if len(parts) >= 2:
            words = [_fact_words(part) for part in parts]
            dropped: set[int] = set()
            for at, mine in enumerate(words):
                if len(mine) < _PART_MIN_WORDS:
                    continue
                holder = next(
                    (
                        other
                        for other, theirs in enumerate(words)
                        if other != at
                        and other not in dropped
                        and mine <= theirs
                        and (mine != theirs or other < at)
                    ),
                    None,
                )
                if holder is None:
                    continue
                dropped.add(at)
                field = _PART_FIELD.match(parts[at])
                if field and not _PART_FIELD.match(parts[holder]):
                    parts[holder] = f"{field.group(0)}{parts[holder]}"
                extra = [
                    label for label in _labels(parts[at]) if label not in _labels(parts[holder])
                ]
                if extra:
                    parts[holder] = _cite_sentence(
                        _CITATION.sub("", parts[holder]).rstrip() + ".",
                        [*_labels(parts[holder]), *extra],
                    ).removesuffix(".")
            if dropped:
                kept = [part for at, part in enumerate(parts) if at not in dropped]
                text = f"{lead}{'; '.join(kept)}{stop}"
        if text != sentence.text:
            sentence.text = text
            changed = True
    return _render(sentences, line_count) if changed else body


def _record_label_once(body: str) -> str:
    """Item 7 — consecutive sentences carrying the same record or encounter label are one block:
    the label is written on its first sentence, and the block is one line. TASK-1079 L3 — and one
    sentence, its parts joined with ";", so an uncited sentence written after a record on its line
    is never mistaken for the record's (the restore and the coverage read it as this visit's)."""
    if not body.strip():
        return body
    line_count = len(body.split("\n"))
    sentences = _sentences(body)
    written = {s.line for s in sentences}
    previous: _Sentence | None = None
    label: str | None = None
    changed = False
    for sentence in sentences:
        m = _RECORD_OR_ENCOUNTER_LEAD.match(sentence.text)
        if m is None:
            previous, label = sentence, None
            continue
        this = re.sub(r"\s+", " ", m.group("label")).lower()
        joined: str | None = None
        if previous is not None and label == this:
            if this.startswith("earlier record"):
                joined = _joined(previous.text)
            elif sentence.line != previous.line and not previous.text.rstrip().endswith(
                (".", "!", "?", ";", ":", ",")
            ):
                # An encounter's sentences cite its transcript: they stay sentences. A list item
                # written without a stop ("- BP 150/95 [S8 E1]") is closed with one.
                joined = previous.text.rstrip() + ";"
            else:
                joined = previous.text
        if previous is not None and joined is not None:
            sentence.text = sentence.text[m.end() :]
            if sentence.line != previous.line or joined != previous.text:
                previous.separator = " "
            previous.text = joined
            sentence.line = previous.line
            changed = True
        else:
            label = this
        previous = sentence
    return _render(sentences, line_count, emptied=written) if changed else body


_RECORD_LABEL_COLON = re.compile(
    r"^(?P<lead>\s*(?:[-*•–—]+\s*)?earlier record(?:\s*\([^)]*\))?\s*:\s*)", re.IGNORECASE
)
_CURRENT_LIST_LEAD = re.compile(
    r"^current\s+(?=(?:medications?|medicines?|drugs?|treatments?)\b)", re.I
)
_ON_LEAD = re.compile(
    r"^(?:(?:the )?patient (?:is|was) )?(?:currently |presently )?(?:on|taking)\s+(?=\S)", re.I
)
_CURRENTLY_ON = re.compile(r"\b(?:(?:is|are) )?(?:currently|presently) (on|taking)\b", re.I)
_CURRENTLY = re.compile(r"\b(?:currently|presently)\s+", re.I)


def _record_not_current(body: str) -> str:
    """Round 9 D3 — "Earlier record (2025-11-14): Known hypertension, currently on amlodipine …"
    (e2e r9 e1): a record's medicine list is not today's. The live note's rule
    (``turn-contract.ts`` ``withClinicRecordLabels``, TASK-1078/1079), ported for the final note:
    a "Current medications" / "(The patient is) currently on" lead is "Medications:", "is
    currently on / taking" is "was on / taking", and any other "currently" goes — inside an
    earlier-record sentence only."""
    if not body.strip() or not re.search(r"\b(?:current|presently)", body, re.I):
        return body
    line_count = len(body.split("\n"))
    sentences = _sentences(body)
    changed = False
    for sentence in sentences:
        m = _RECORD_LABEL_COLON.match(sentence.text)
        if m is None:
            continue
        rest = sentence.text[m.end() :]
        text = _CURRENT_LIST_LEAD.sub("", rest)
        text = _ON_LEAD.sub(
            lambda lead: (
                "Medications: "
                if re.search(r"\b(?:currently|presently|patient)\b", lead.group(0), re.I)
                else lead.group(0)
            ),
            text,
        )
        text = _CURRENTLY_ON.sub(lambda on: f"was {on.group(1).lower()}", text)
        text = _CURRENTLY.sub("", text)
        if text != rest and text:
            sentence.text = f"{m.group('lead')}{text[0].upper()}{text[1:]}"
            changed = True
    return _render(sentences, line_count) if changed else body


def _one_not_discussed(body: str) -> str:
    """Item 10 — "not discussed" is written one way, "Not discussed", as a section's or a field's
    whole value; a sentence that says it ("Smoking was not discussed") is left alone."""
    if not body.strip():
        return body
    if re.fullmatch(r"\s*not\s+discussed\s*[.!]?\s*", body, re.IGNORECASE):
        return _NOT_DISCUSSED
    out = re.sub(
        r"(?P<pre>:\s*)not\s+discussed\b",
        lambda m: f"{m.group('pre')}{_NOT_DISCUSSED}",
        body,
        flags=re.IGNORECASE,
    )
    return re.sub(
        r"(?m)(?P<pre>^\s*(?:[-*•–—]+\s*)?|(?<=[.!?])\s+)not\s+discussed(?=\s*[.!]?\s*$)",
        lambda m: f"{m.group('pre')}{_NOT_DISCUSSED}",
        out,
        flags=re.IGNORECASE,
    )


#: Item 11 — misspellings a clinic sheet carries into the note, corrected (owner 2026-10-19:
#: "ocassional" → "occasional"). A short, conservative map of unambiguous medical misspellings —
#: a lexicon of the post-pass, deliberately not a spellchecker.
_MISSPELLINGS: dict[str, str] = {
    "ocassional": "occasional",
    "ocasional": "occasional",
    "occassional": "occasional",
    "ocassionally": "occasionally",
    "ocasionally": "occasionally",
    "occassionally": "occasionally",
    "hypertention": "hypertension",
    "diabeties": "diabetes",
    "breathlesness": "breathlessness",
    "brethlessness": "breathlessness",
    "palpitaions": "palpitations",
    "giddyness": "giddiness",
    "alergy": "allergy",
    "alergic": "allergic",
    "alergies": "allergies",
    "pateint": "patient",
    "paitent": "patient",
    "recieved": "received",
    "perscribed": "prescribed",
    "thyroidectmy": "thyroidectomy",
}
_MISSPELLING = re.compile(r"\b(?:" + "|".join(_MISSPELLINGS) + r")\b", re.IGNORECASE)


def _corrected_misspellings(body: str) -> str:
    def _fix(match: re.Match[str]) -> str:
        word = match.group(0)
        right = _MISSPELLINGS[word.lower()]
        if word.isupper():
            return right.upper()
        return right.capitalize() if word[0].isupper() else right

    return _MISSPELLING.sub(_fix, body)


# --- TASK-1079 round 10 (local e2e, 2026-10-19) ---------------------------------------------------

_RECORD_LABEL_PARTS = re.compile(
    r"^(?P<marker>\s*(?:[-*•–—]+\s*)?)earlier record(?:\s*\((?P<date>[^)]*)\))?\s*:\s*",
    re.IGNORECASE,
)
#: TASK-1096 D2 — an earlier record's sentence as the model writes it: the label with its colon, or
#: with a verb in its place ("Earlier record (2026-06-20) documented Type 2 diabetes on metformin …").
#: Recognition only: ``_RECORD_LABEL_PARTS`` is the one that strips the label, and a colon-less
#: sentence has no label to strip.
_RECORD_SENTENCE_LEAD = re.compile(
    r"^\s*(?:[-*•–—]+\s*)?earlier record(?:\s*\([^)]*\))?\s*(?::|(?=\s*(?:documented|documents|"
    r"recorded|records|noted|notes|stated|states|showed|shows|listed|lists|reported|reports|"
    r"had|has|included|includes|indicated|indicates)\b))",
    re.IGNORECASE,
)


def _current_result_labels(plan: NotePlanV1) -> frozenset[str]:
    """The labels of THIS visit's results (a results block that is not history): the open's
    vitals, today's test results — never an earlier record."""
    labels: set[str] = set()
    for block in plan.blocks:
        if block.role != "results" or block.label.lower().startswith("history"):
            continue
        for row in block.content.splitlines():
            if m := re.match(r"^\s*\[(?P<label>R\d+)\]", row):
                labels.add(m.group("label"))
    return frozenset(labels)


def _current_readings_text(plan: NotePlanV1) -> str:
    """TASK-1119 — this visit's results as the post-pass reads them: the readings they state are
    this visit's. A clinic line the composer marked superseded is the clinic's record."""
    return "\n".join(
        _normalise(row)
        for block in plan.blocks
        if block.role == "results" and not block.label.lower().startswith("history")
        for row in block.content.splitlines()
        if "clinic record, not this visit's reading" not in row
    )


def _cited_result_labels(text: str) -> set[str]:
    return {
        label
        for body in _CITATION.findall(text)
        for label in re.findall(r"(?<![\w-])R\d+(?![\w-])", body)
    }


def _record_holders(text: str, entries: Sequence[_Entry]) -> list[_Entry]:
    """The earlier records that state ``text``: every number and three quarters of its words —
    every word of a short one ("Hypertension (known)") — never a share of a few common words."""
    tokens = _restating_tokens(text)
    if not tokens:
        return []
    if len(tokens) < _HISTORY_MIN_WORDS:
        return [e for e in entries if all(_Vocab(e.tokens).has(token) for token in tokens)]
    return [e for e in entries if _Vocab(e.tokens).covers(tokens)]


def _encounter_named_by(date: str, times: Mapping[int, str | None]) -> int | None:
    """The encounter of this consultation whose start time a record label's "date" is."""
    said = re.sub(r"\s+", " ", date).strip().lower()
    for seq, time in times.items():
        if time and time.lower() in said:
            return seq
    return None


def _capitalised(text: str) -> str:
    return f"{text[0].upper()}{text[1:]}" if text else text


#: Round 13 #2 — an absence that names no condition, only that nothing was recorded: "No family
#: history documented". A named negative ("No family history of asthma was documented", TASK-1076)
#: is a statement about the patient and keeps its label.
_GENERIC_ABSENCE = re.compile(
    r"^no\s+(?:known\s+|significant\s+|relevant\s+)?(?:(?:family|social|past|medical|surgical|"
    r"personal|drug|treatment)\s+)*(?:history|records?|information|details?|data)\s*"
    r"(?:(?:is|was|were|has\s+been|have\s+been)\s+)?(?:documented|recorded|available|reported|"
    r"noted|mentioned|stated|given|provided)?\s*[.!]?$",
    re.IGNORECASE,
)


def _without_unheld_absences(
    body: str,
    entries: Sequence[_Entry],
    lines: Sequence[_SpokenLine],
    flag: Callable[[str], None],
) -> str:
    """Round 13 #2 — an uncited "Earlier record: No family history documented" that the
    pre-summary labelling (:func:`_label_short_history`) wrote after :func:`_checked_record_labels`
    ran (e2e r13 e1: the model wrote it unlabelled): an absence naming no condition
    (:data:`_GENERIC_ABSENCE`) that no dated record and no transcript line states is not written —
    the section is "Not discussed"."""
    if not body.strip() or not re.search(r"earlier record", body, re.IGNORECASE):
        return body
    line_count = len(body.split("\n"))
    sentences = _sentences(body)
    kept: list[_Sentence] = []
    for sentence in sentences:
        m = _RECORD_LABEL_PARTS.match(sentence.text)
        rest = sentence.text[m.end() :].strip() if m else ""
        if (
            m is not None
            and not _CITATION.search(sentence.text)
            and _GENERIC_ABSENCE.match(rest)
            and not any(e.date for e in _record_holders(rest, entries))
            and not _lines_restating(rest, lines)
        ):
            flag(f'Removed "{rest.rstrip(".")}": no dated earlier record states it.')
            continue
        kept.append(sentence)
    if len(kept) == len(sentences):
        return body
    return _render(kept, line_count, emptied=_emptied(body, kept)) or _NOT_DISCUSSED


def _label_held_short_facts(
    body: str, entries: Sequence[_Entry], spoken: _Vocab, current_readings: str = ""
) -> str:
    """Round 13 #3 — an uncited short sentence ("Known hypertension.", e2e r13 e1 History of
    Illness) that a dated clinic record states word for word, and no transcript line states, is
    that record's: "Earlier record (2025-11-14): Known hypertension." A short phrase the
    pre-summary wrote verbatim is :func:`_label_short_history`'s; a negative is never labelled."""
    if not body.strip() or not entries:
        return body
    line_count = len(body.split("\n"))
    sentences = _sentences(body)
    changed = False
    for sentence in sentences:
        text = _LIST_MARKER.sub("", sentence.text).strip()
        words = _PLAIN_WORD.findall(text.lower())
        if (
            not words
            or len(words) > _SHORT_MAX_WORDS
            or _CITATION.search(text)
            or text.endswith(":")
            or _ALREADY_HISTORY.search(text)
            or _RECORD_OR_ENCOUNTER_LEAD.match(text)
            or _PLACEHOLDER_TEXT.match(text)
            or _NEGATIVE.match(text)
            or not _restating_tokens(text)
            or spoken.covers(_tokens(_normalise(text)))
            or _only_readings_of(text, current_readings)
        ):
            continue
        dates = sorted({e.date for e in _record_holders(text, entries) if e.date}, reverse=True)
        if not dates:
            continue
        sentence.text = _with_lead(sentence.text, f"Earlier record ({dates[0]}): ")
        changed = True
    return _render(sentences, line_count) if changed else body


#: Round 13 #3 — the clinic sheet's field name after a record's label: "Earlier record
#: (2025-11-14): Chief Complaints: occasional palpitations" (e2e r13 e1, Past Medical History).
_RECORD_FIELD_NAME = re.compile(
    r"(?P<lead>(?:^|(?<=[.!?;]))[ \t]*(?:[-*•–—]+[ \t]*)?earlier record(?:[ \t]*\([^)\n]*\))?"
    r"[ \t]*:[ \t]*)(?:chief[ \t]+complaints?|presenting[ \t]+complaints?|c/o)[ \t]*:[ \t]*"
    r"(?P<first>\w)",
    re.IGNORECASE | re.MULTILINE,
)


def _without_record_field_names(body: str) -> str:
    """Round 13 #3 — "Earlier record (2025-11-14): Chief Complaints: occasional palpitations" is
    "Earlier record (2025-11-14): Occasional palpitations"."""
    return _RECORD_FIELD_NAME.sub(lambda m: f"{m.group('lead')}{m.group('first').upper()}", body)


def _without_citation_labels(text: str, labels: Collection[str]) -> str:
    """``text`` with ``labels`` out of its citation brackets; an emptied bracket goes."""

    def _keep(m: re.Match[str]) -> str:
        kept = [part.strip() for part in m.group(1).split(",") if part.strip() not in labels]
        return f"[{', '.join(kept)}]" if kept else ""

    text = re.sub(r"\[([^\]]*)\]", _keep, text)
    return re.sub(r"\s+(?=[.!?;,]|$)", "", re.sub(r"[ \t]{2,}", " ", text)).strip()


def _checked_record_labels(
    body: str,
    entries: Sequence[_Entry],
    lines: Sequence[_SpokenLine],
    times: Mapping[int, str | None],
    segment_encounters: Mapping[str, str],
    current_results: frozenset[str],
    flag: Callable[[str], None],
    history: Sequence[_HistoryLine] = (),
    current_readings: str = "",
) -> str:
    """Round 10 #2 — "Earlier record (<date>):" is a dated clinic / pre-visit record's only (e2e r10:
    "Earlier record (2026-03-03): Metformin five hundred milligrams …", spoken in encounter 1 and
    dated with the neurology sheet; "Earlier record (2026-10-19 05:51 UTC): Patient had chest
    tightness …", encounter 1 of this consultation; "Earlier record: Blood pressure reading today
    is 142/90 mmHg [R1]", the open's vitals; "Earlier record: No family history documented.",
    stated by nothing). A labelled sentence that cites the transcript, names an encounter's time,
    cites this visit's results, or that no record states but a transcript line does, is this
    consultation's — an earlier encounter's carries ``Encounter N (<time>):`` and cites its line;
    a record dated with a sheet that does not state it carries the sheet that does; a negative
    nothing states is not written. A positive sentence nothing states keeps the model's label."""
    if not body.strip() or not re.search(r"earlier record", body, re.IGNORECASE):
        return body
    last = max(times) if times else 0

    def _lead(seq: int | None) -> str:
        return _encounter_lead(seq, times) if seq is not None and last >= 2 and seq < last else ""

    line_count = len(body.split("\n"))
    sentences = _sentences(body)
    kept: list[_Sentence] = []
    changed = False
    for sentence in sentences:
        m = _RECORD_LABEL_PARTS.match(sentence.text)
        rest = sentence.text[m.end() :] if m else ""
        if m is None or not re.search(r"\w", _ANY_BRACKET.sub(" ", rest)):
            kept.append(sentence)
            continue
        marker, date = m.group("marker"), (m.group("date") or "").strip() or None
        cites = " ".join(_CITATION.findall(sentence.text))
        text: str | None = sentence.text
        # Round 11 follow-up — a dated record that states it keeps its label, transcript-cited or
        # not: the clinic sheet's "Allergy: penicillin (rash)" is content (a citation its line does
        # not state is the citation step's to drop). Its date is the sheet's that states it.
        dated = [e for e in _record_holders(rest, entries) if e.date] if cites else []
        if dated and _TRANSCRIPT_LABEL.search(cites):
            dates = sorted({e.date for e in dated if e.date}, reverse=True)
            if date not in dates:
                text = f"{marker}Earlier record ({dates[0]}): {rest}"
        elif _TRANSCRIPT_LABEL.search(cites):
            seqs = _cited_encounters(sentence.text, segment_encounters)
            text = f"{marker}{_lead(max(seqs) if seqs else None)}{_capitalised(rest)}"
        elif date and (seq := _encounter_named_by(date, times)) is not None:
            labels = _lines_restating(rest, [line for line in lines if line.seq == seq])
            text = f"{marker}{_lead(seq)}{_capitalised(_cite_sentence(rest, labels))}"
        elif cited_results := _cited_result_labels(sentence.text) & current_results:
            held = sorted({e.date for e in _record_holders(rest, entries) if e.date}, reverse=True)
            # TASK-1119 AC-2 — a reading this visit's cited result states is that result's, whatever
            # record repeats the number.
            if not held or _only_readings_of(rest, current_readings):
                text = f"{marker}{_capitalised(rest)}"
            else:
                # Round 13 #1 — a sentence a dated clinic record states is that record's, whatever
                # result label the model cited ("Earlier record (2025-11-14): Known hypertension
                # [R1]", e2e r13): its label stays, this visit's result label goes. Stripping the
                # label wrote the record as today's — the revisit then lost it.
                kept_date = date if date in held else held[0]
                rest = _without_citation_labels(rest, cited_results)
                text = f"{marker}Earlier record ({kept_date}): {rest}"
        elif (
            not cites
            and _NEGATIVE.match(rest)
            and not any(e.date for e in _record_holders(rest, entries))
            and not _lines_restating(rest, lines)
        ):
            # Round 12 c — an absence ("No family history documented") only the pre-summary model
            # wrote is no dated record's: it is not written (e2e r12 e1).
            flag(f'Removed "{rest.strip()}": no dated earlier record states it.')
            text = None
        # TASK-1119 AC-6 — what a transcript line of this consultation states is this consultation's,
        # whatever record also covers it (BREN "Repeat TSH and free T4 in six weeks"). A sentence
        # copied word for word from a record that a line only says in other words stays the record's
        # (round 11 follow-up: the sheet's "Allergy: penicillin (rash)").
        elif (labels := _lines_restating(rest, lines)) and not _record_copy_only(
            rest, entries, lines
        ):
            seq = max((line.seq or 0 for line in lines if line.label in labels), default=None)
            text = f"{marker}{_lead(seq)}{_capitalised(_cite_sentence(rest, labels))}"
        elif holders := _record_holders(rest, entries):
            if date and _LINE_DATE.fullmatch(date):
                text = _record_redated(marker, date, rest, holders, history)
        elif (
            date
            and _LINE_DATE.fullmatch(date)
            and (line := _restated_history(rest, history)) is not None
            and line.date != date
        ):
            # TASK-1119 AC-5 — the line it was copied from is another record's (GEN: the May plan,
            # labelled with the July note that stopped its glimepiride).
            text = f"{marker}Earlier record{f' ({line.date})' if line.date else ''}: {rest}"
        elif not cites and _NEGATIVE.match(rest):
            flag(f'Removed "{rest.strip()}": no earlier record or transcript line states it.')
            text = None
        if text != sentence.text:
            changed = True
        if text is not None:
            sentence.text = text
            kept.append(sentence)
    if not changed:
        return body
    return _render(kept, line_count, emptied=_emptied(body, kept)) or _NOT_DISCUSSED


def _record_copy_only(text: str, entries: Sequence[_Entry], lines: Sequence[_SpokenLine]) -> bool:
    """``text`` is a record's word for word, and no transcript line's word for word."""
    plain = _normalise(_ANY_BRACKET.sub(" ", text)).strip(" .,;").lower()
    if not plain:
        return False
    in_record = any(plain in entry.text.lower() for entry in entries)
    return in_record and not any(plain in line.text.lower() for line in lines)


def _record_redated(
    marker: str, date: str, rest: str, holders: Sequence[_Entry], history: Sequence[_HistoryLine]
) -> str:
    """TASK-1119 AC-5 — a record label naming the record that carries the sentence best: the one
    with the line it was copied from, else the largest share of its words. A tie gives no date."""
    plain = _normalise(_ANY_BRACKET.sub(" ", rest))
    readings = _dated_vital_readings(plain)
    holders = _stating_its_readings(rest, holders)
    if readings and not holders:
        return f"{marker}Earlier record: {rest}"
    line = _restated_history(rest, history)
    tokens = _tokens(plain)
    best = line.date if line is not None else None
    if readings and best not in {entry.date for entry in holders}:
        best = None
    if best is None and tokens:
        holder = _largest_share_entry(tokens, holders)
        if holder is None or holder.date is None:
            return f"{marker}Earlier record: {rest}"
        best = holder.date
    return f"{marker}Earlier record ({best or date}): {rest}"


def _only_readings_of(text: str, current_readings: str) -> bool:
    """The sentence states vital readings, and this visit's results state every one of them."""
    readings = _dated_vital_readings(_normalise(_ANY_BRACKET.sub(" ", text)))
    if not readings or not current_readings:
        return False
    stated = _dated_vital_readings(current_readings)
    return all(
        value in stated.get(vital, ()) for vital, values in readings.items() for value in values
    )


#: Round 10 #8 — a sentence about the sources, not the patient: "Examination findings are not
#: detailed in the transcript."
_META_SOURCE = re.compile(
    r"\b(?:not|never)\s+(?:been\s+)?(?:detailed|documented|described|mentioned|stated|recorded|"
    r"provided|specified|reported|discussed|available|included|captured|given|covered)\s+"
    r"(?:in|by|within|from)\s+(?:the\s+)?(?:(?:consultation|visit|available|provided)\s+)?"
    r"(?:transcripts?|sources?|conversation|recording|dialogue|audio)\b"
    r"|\b(?:the\s+)?(?:transcripts?|sources?|conversation|recording|dialogue)\s+(?:does|do|did)"
    r"\s+not\s+(?:detail|document|describe|mention|state|record|provide|specify|include|cover)\b",
    re.IGNORECASE,
)


#: TASK-1092 w6a R20-1 — a remark that THIS encounter stated nothing, labelled as an earlier record
#: ("Earlier record: No specific diagnosis stated in this encounter.", cited or not): no record says
#: what this encounter did not state. (Unlabelled, the unsupported-negative rule takes it, and says
#: so in the coverage.)
_META_ENCOUNTER = re.compile(
    r"^\s*(?:[-*•–—]+\s*)?earlier\s+record(?:\s*\([^)]*\))?\s*:\s*no\b[^.]{0,80}?\b"
    r"(?:stated|mentioned|documented|recorded|discussed|specified|reported|given)\s+"
    r"(?:in|during|at|for)\s+(?:this|the|today'?s)\s+(?:encounter|visit|consultation)\b",
    re.IGNORECASE,
)


_META_ENCOUNTER_ANY = re.compile(_META_ENCOUNTER.pattern.replace("^", "", 1), re.IGNORECASE)


#: R20-1 — the same remark, unlabelled: a cited one is no statement of the line it cites.
_META_ENCOUNTER_BARE = re.compile(
    r"^\s*(?:[-*•–—]+\s*)?no\b[^.]{0,80}?\b"
    r"(?:stated|mentioned|documented|recorded|discussed|specified|reported|given)\s+"
    r"(?:in|during|at|for)\s+(?:this|the|today'?s)\s+(?:encounter|visit|consultation)\b",
    re.IGNORECASE,
)
_META_ENCOUNTER_BARE_ANY = re.compile(
    _META_ENCOUNTER_BARE.pattern.replace("^", "", 1), re.IGNORECASE
)


def _is_meta_sentence(text: str) -> bool:
    if _META_ENCOUNTER.match(text) or (_META_ENCOUNTER_BARE.match(text) and _CITATION.search(text)):
        return True
    return bool(
        _META_SOURCE.search(text) and not _SOURCE_LABEL.search(" ".join(_CITATION.findall(text)))
    )


def _without_meta_sentences(body: str) -> str:
    """Round 10 #8 — a sentence that remarks on what the transcript does not say is not note text
    (e2e r10 v2, Clinical Examination Updates); a section left with nothing is "Not discussed".
    TASK-1092 w6a R20-1 — nor one that remarks this encounter stated nothing, labelled or cited."""
    if not body.strip() or not (
        _META_SOURCE.search(body)
        or _META_ENCOUNTER_ANY.search(body)
        or _META_ENCOUNTER_BARE_ANY.search(body)
    ):
        return body
    line_count = len(body.split("\n"))
    sentences = _sentences(body)
    kept = [s for s in sentences if not _is_meta_sentence(s.text)]
    if len(kept) == len(sentences):
        return body
    return _render(kept, line_count, emptied=_emptied(body, kept)) or _NOT_DISCUSSED


#: Round 10 #8 — a source narrated as the sentence's subject: "Encounter 2 states the ECG was
#: normal …", "The transcript notes that …", "According to Encounter 1, …".
_NARRATION_LEAD = re.compile(
    r"^(?P<marker>\s*(?:[-*•–—]+\s*)?)(?:"
    r"(?:in\s+)?(?:(?P<who>encounter\s+(?P<seq>\d+)(?:\s*\([^)]*\))?)|(?:the\s+)?(?:transcript|"
    r"consultation|conversation|recording))\s*,?\s+(?:it\s+(?:is|was)\s+)?(?:states?|stated|notes?|"
    r"noted|mentions?|mentioned|documents?|documented|records?|recorded|reports?|reported|"
    r"indicates?|indicated|shows?|showed|says|said|confirms?|confirmed)(?:\s+that)?\s+"
    r"|according\s+to\s+(?:the\s+)?(?:(?P<who2>encounter\s+(?P<seq2>\d+)(?:\s*\([^)]*\))?)|"
    r"transcript|consultation|conversation|recording)\s*,\s*"
    r")(?=\S)",
    re.IGNORECASE,
)


def _without_source_narration(body: str, times: Mapping[int, str | None]) -> str:
    """Round 10 #8 — "Encounter 2 states the ECG was normal and the troponin was 12 …" (e2e r10 v3):
    the narration goes and the statement stays; an earlier encounter's carries ``Encounter N
    (<time>):``, the label every other earlier-encounter sentence carries."""
    if not body.strip() or not re.search(
        r"\b(?:encounter\s+\d|transcript|consultation|conversation|recording)", body, re.I
    ):
        return body
    last = max(times) if times else 0
    line_count = len(body.split("\n"))
    sentences = _sentences(body)
    changed = False
    for sentence in sentences:
        m = _NARRATION_LEAD.match(sentence.text)
        if m is None:
            continue
        seq_text = m.group("seq") or m.group("seq2")
        seq = int(seq_text) if seq_text else None
        rest = _capitalised(sentence.text[m.end() :])
        lead = _encounter_lead(seq, times) if seq is not None and last >= 2 and seq < last else ""
        sentence.text = f"{m.group('marker')}{lead}{rest}"
        changed = True
    return _render(sentences, line_count) if changed else body


def _without_heading_echo(body: str, title: str) -> str:
    """Round 10 #8 — a section's own heading written again inside its body, after a sentence
    ("… once daily. Treatment History & Response: Metformin increased …", e2e r10 v3)."""
    if not title.strip() or not body.strip():
        return body
    if title.lower() in body.lower():
        echo = re.compile(rf"(?<=[.!?;])(?P<space>\s+)[*_#\s]*{re.escape(title)}[*_\s]*:\s*", re.I)
        body = echo.sub(lambda m: m.group("space"), body)
    # Round 11 c — the heading in its own words, or a run of them, as a label: "Review of previous
    # plan and adherence: …" / "Previous plan: …" under "Review of Previous Plan & Adherence".
    heading = _heading_words(title)
    if len(heading) < 2:
        return body

    def _stripper(text: str) -> Callable[[re.Match[str]], str]:
        def _strip(m: re.Match[str]) -> str:
            words = _heading_words(m.group("label"))
            if len(words) < 2 or not _contiguous_in(words, heading):
                return m.group(0)
            # A short proper prefix of a compound heading is the template's own field label
            # ("Prepared By: Dr. Menon" under "Prepared By & Signatories") — content, not an echo.
            # TASK-1092 w4a D9 — a long one is the heading echoed ("Review of previous plan:"
            # under "Review of Previous Plan & Adherence", e2e r19 v2).
            if (
                len(words) <= _FIELD_LABEL_MAX_WORDS
                and len(words) < len(heading)
                and heading[: len(words)] == words
            ):
                return m.group(0)
            rest = text[m.end() :]
            lead = m.group("lead")
            return lead if not rest[:1].islower() else lead + "\x00"

        return _strip

    out = _HEADING_LABEL.sub(_stripper(body), body)
    # TASK-1092 w4a D9 — the echo behind a dated record / encounter label ("Earlier record
    # (2026-06-20): Review of previous plan: Advised diet control …").
    out = _DATED_HEADING_LABEL.sub(_stripper(out), out)
    if out == body:
        return body
    out = re.sub(r"\x00(.)", lambda m: m.group(1).upper(), out)
    return out.strip() or _NOT_DISCUSSED


#: Round 11 c — a label at a line's start or after a sentence's end: its words, then a colon.
_HEADING_LABEL = re.compile(
    r"(?:^|(?<=[.!?;]))(?P<lead>[ \t]*(?:[-*•–—]+[ \t]*)?)[*_#]*"
    r"(?P<label>[A-Za-z][A-Za-z&/'’ -]{0,80}?)[*_]*[ \t]*:[ \t]*",
    re.MULTILINE,
)


#: TASK-1092 w4a D9 — a compound heading's first part this short is a field label ("Prepared By").
_FIELD_LABEL_MAX_WORDS = 2
#: TASK-1092 w4a D9 — a heading label right after a dated record / encounter label.
_DATED_HEADING_LABEL = re.compile(
    r"(?P<lead>(?:^|(?<=[.!?;]))[ \t]*(?:[-*•–—]+[ \t]*)?(?:earlier record|encounter \d+)"
    r"\s*\([^)]*\)\s*:[ \t]*)[*_#]*(?P<label>[A-Za-z][A-Za-z&/'’ -]{0,80}?)[*_]*[ \t]*:[ \t]*",
    re.IGNORECASE | re.MULTILINE,
)


def _heading_words(text: str) -> list[str]:
    return re.findall(r"[a-z]+", text.lower().replace("&", " and "))


def _contiguous_in(words: Sequence[str], heading: Sequence[str]) -> bool:
    n = len(words)
    return any(list(heading[i : i + n]) == list(words) for i in range(len(heading) - n + 1))


#: Round 10 #4 — the words a sentence wraps around a reading that are not a statement of their own.
_READING_WORDS = frozenset(
    "bp b p blood pressure pressures reading readings is was were of at today today's todays "
    "current currently recorded measured noted the a an patient patient's patients his her their "
    "value in this consultation visit vitals vital signs sign mmhg mm hg bpm and on with".split()
)


def _only_reading(text: str) -> bool:
    """``text`` states a reading and nothing else ("Current blood pressure is 150/95 mmHg")."""
    bare = _LEADS.sub(" ", _ANY_BRACKET.sub(" ", text))
    bare = re.sub(r"\bencounter\s+\d+(?:\s*\([^)]*\))?", " ", bare, flags=re.IGNORECASE)
    prose = _normalise(bare)
    if not (_readings(prose) or _BP_VALUE.search(prose)):
        return False
    words = re.findall(r"[a-z']+", re.sub(r"\d+(?:\.\d+)?(?:/\d+)?", " ", prose))
    return all(word.strip("'") in _READING_WORDS for word in words)


#: Round 17 F5 — the words of a reading set of several vitals ("HR 82, BP 146/90").
_READING_SET_WORDS = _READING_WORDS | frozenset(
    "hr pulse heart rate rr respiratory resp spo2 spo sat sats saturation oxygen o2 temperature "
    "temp beats per minute min".split()
)


def _reading_set(text: str) -> frozenset[str]:
    """The values of a sentence that states vitals and nothing else, else none."""
    bare = _ANY_BRACKET.sub(" ", text)
    prose = _normalise(bare)
    values = _reading_values(text)
    if not values:
        return frozenset()
    words = re.findall(r"[a-z0-9']+", re.sub(r"\d+(?:\.\d+)?(?:/\d+)?", " ", prose))
    if all(word.strip("'") in _READING_SET_WORDS for word in words):
        return frozenset(values)
    return frozenset()


def _one_reading_set(body: str) -> str:
    """Round 17 F5 — within a section one statement of a reading set (e2e r16 revisit examination:
    "HR 82, BP 146/90 [S67 E2]. BP 146/90, HR 82 [R3]." — the spoken set and the clinic's
    measured set, the same values in another order): the statement citing the transcript stays,
    else the first; an earlier encounter's or record's reading is never one of them."""
    if not body.strip():
        return body
    sentences = _sentences(body)
    seen: dict[frozenset[str], int] = {}
    dropped: set[int] = set()
    for at, sentence in enumerate(sentences):
        if _RECORD_OR_ENCOUNTER_LEAD.match(sentence.text) or EARLIER_RECORD_LEAD.match(
            sentence.text
        ):
            continue
        values = _reading_set(sentence.text)
        if not values:
            continue
        if values not in seen:
            seen[values] = at
            continue
        first = seen[values]
        spoken = " ".join(_CITATION.findall(sentence.text))
        if _TRANSCRIPT_LABEL.search(spoken) and not _TRANSCRIPT_LABEL.search(
            " ".join(_CITATION.findall(sentences[first].text))
        ):
            dropped.add(first)
            seen[values] = at
        else:
            dropped.add(at)
    if not dropped:
        return body
    kept = [s for i, s in enumerate(sentences) if i not in dropped]
    return _render(kept, len(body.split("\n")), emptied=_emptied(body, kept)) or _NOT_DISCUSSED


#: Round 17 F13 — a sentence that opens with a lower-case conjunction is the rest of the sentence
#: before it ("… until the results [S44 E1]. and tell us if it continues.", e2e r16 education).
_DANGLING_CONJUNCTION = re.compile(r"^(?P<lead>\s*)(?:and|or|but|so|then)\s+(?=[a-z])")


def _without_dangling_fragments(body: str) -> str:
    """Round 17 F13 — the fragment joins the sentence before it on its line as its last clause
    (", and tell us if it continues"), the citation where the model wrote it; with no sentence
    before it, it starts with its own word, capitalised. Nothing is dropped."""
    if not body.strip() or not re.search(r"(?:^|[.!?]\s+)(?:and|or|but|so|then)\s+[a-z]", body):
        return body
    sentences = _sentences(body)
    kept: list[_Sentence] = []
    changed = False
    for sentence in sentences:
        m = _DANGLING_CONJUNCTION.match(sentence.text)
        if m is None:
            kept.append(sentence)
            continue
        changed = True
        previous = kept[-1] if kept and kept[-1].line == sentence.line else None
        if previous is None:
            sentence.text = _capitalised(sentence.text[m.end() :])
            kept.append(sentence)
            continue
        head = re.sub(r"[.!?]+\s*$", "", previous.text.rstrip())
        previous.text = f"{head}, {sentence.text.strip()}"
        previous.separator = sentence.separator
    if not changed:
        return body
    return _render(kept, len(body.split("\n")))


def _reading_values(text: str) -> set[str]:
    prose = _normalise(_ANY_BRACKET.sub(" ", text))
    found = {value for values in _readings(prose).values() for value in values}
    return found | set(_BP_VALUE.findall(prose))


def _without_reading(sentence: str, value: str) -> str | None:
    """``sentence`` without its statement of ``value``: ``""`` when that is all it states, the rest
    when the reading is its own clause ("…, blood pressure 150/95 mmHg [S8 E1]") or a
    parenthesis ("High blood pressure (BP 150/95 mmHg)"), ``None`` when it cannot be cut safely."""
    if _only_reading(sentence):
        return ""

    def _paren(m: re.Match[str]) -> str:
        return "" if _value_in(m.group(1), value) and _only_reading(m.group(1)) else m.group(0)

    cut = re.sub(r"\s*\(([^()]*)\)", _paren, sentence)
    if cut != sentence:
        return cut
    parts = _clauses(sentence)
    kept = [
        (text, run)
        for text, run, _ in parts[:-1]
        if not (_value_in(_normalise(text), value) and _only_reading(text))
    ]
    if len(kept) == len(parts) - 1 or not kept:
        return None
    first = kept[0][0]
    if first != parts[0][0]:
        first = _capitalised(_CLAUSE_LEAD.sub("", first))
    out = "".join(text + run for text, run in [(first, kept[0][1]), *kept[1:]])
    return out.rstrip(" ,;") + parts[-1][0]


def _reading_written_once(
    plan: NotePlanV1,
    out: dict[str, str],
    keys: Sequence[str],
    spoken: str,
    measured: Collection[str] = (),
) -> None:
    """Round 10 #4 — "BP 150/95" under Medications, Physical Examination, Investigations and
    Diagnosis (e2e r10 e1): a reading this consultation states is written once — under the current
    examination when it carries it, else in the first section of the template that does.
    Elsewhere a sentence that is only the reading goes, and a reading clause beside other content
    is cut; a sentence the reading cannot be cut out of safely stays whole. Round 11 — a reading
    the clinic measured for this visit (``measured``, cited [R1]) is held the same way."""
    holders: dict[str, list[str]] = {}
    for key in keys:
        for sentence in _sentences(out.get(key, "")):
            if EARLIER_RECORD_LEAD.match(sentence.text):
                continue
            for value in _reading_values(sentence.text):
                if (
                    value in measured or _value_in(spoken, value)
                ) and key not in holders.setdefault(value, []):
                    holders[value].append(key)
    for value, sections in holders.items():
        if len(sections) < 2:
            continue
        keep = next((k for k in sections if _current_exam(plan.heading_title(k))), sections[0])
        for key in sections:
            if key == keep:
                continue
            line_count = len(out[key].split("\n"))
            sentences = _sentences(out[key])
            kept: list[_Sentence] = []
            for sentence in sentences:
                if EARLIER_RECORD_LEAD.match(sentence.text) or value not in _reading_values(
                    sentence.text
                ):
                    kept.append(sentence)
                    continue
                cut = _without_reading(sentence.text, value)
                if cut is None:
                    kept.append(sentence)
                elif cut.strip():
                    sentence.text = cut
                    kept.append(sentence)
            out[key] = _render(kept, line_count, emptied=_emptied(out[key], kept)) or _NOT_DISCUSSED


#: Round 10 #5 — an order of the visit: a medicine started, changed or stopped.
_ORDER_VERB = re.compile(
    r"\b(?:start\w*|initiat\w*|commenc\w*|increas\w*|decreas\w*|reduc\w*|stop\w*|"
    r"discontinu\w*|switch\w*|chang\w*|prescrib\w*|add\w*|titrat\w*)\b",
    re.IGNORECASE,
)
#: A change told as the patient's history ("started on amlodipine in 2023"), not an order today.
_PAST_ORDER = re.compile(
    r"\b(?:ago|last\s+(?:week|month|year|visit)|since|previous(?:ly)?|prior|earlier|was|were|"
    r"had\s+been|in\s+\d{4})\b|\d{4}-\d{2}-\d{2}",
    re.IGNORECASE,
)


_DOSE = re.compile(r"(?<![\w.])\d+(?:\.\d+)?\s*(?:mg|mcg|g|ml|iu|units?)(?![a-z0-9/])")


def _is_order(text: str) -> bool:
    """``text`` starts, changes or stops a dosed medicine ("increased to 1000mg twice daily")."""
    prose = _normalise(_ANY_BRACKET.sub(" ", text))
    return (
        bool(_ORDER_VERB.search(prose))
        and bool(_DOSE.search(prose))
        and not _PAST_ORDER.search(prose)
    )


def _current_plan_keys(plan: NotePlanV1, keys: Sequence[str]) -> tuple[str | None, str | None]:
    follow = next((k for k in keys if re.search(r"\bfollow", plan.heading_title(k), re.I)), None)
    plan_key = next(
        (
            k
            for k in keys
            if k != follow
            and re.search(r"\bplan\b", plan.heading_title(k), re.I)
            and not re.search(r"\bprevious|\bfollow", plan.heading_title(k), re.I)
        ),
        None,
    )
    return plan_key, follow


_TREATMENT_TITLE = re.compile(r"\btreatment\b", re.IGNORECASE)


def _orders_into_plan(
    plan: NotePlanV1,
    out: dict[str, str],
    keys: Sequence[str],
    last: int,
    segment_encounters: Mapping[str, str],
    changes: Mapping[str, _DoseChange],
) -> None:
    """Round 10 #5 — the plan keeps today's orders (e2e r10 v3: the plan was only "Review in 4
    weeks …" while "Metformin increased to 1000mg …" and "Starting amlodipine 5mg …" sat under
    Treatment History & Response): a plan that states no order takes the current encounter's
    medicine orders a treatment section carries, moved (written once)."""
    plan_key, _ = _current_plan_keys(plan, keys)
    if plan_key is None:
        return
    if any(_is_order(s.text) for s in _sentences(out.get(plan_key, ""))):
        return
    moved: list[str] = []
    for key in keys:
        title = plan.heading_title(key)
        if key == plan_key or not _TREATMENT_TITLE.search(title) or _PAST_TITLE.search(title):
            continue
        if not out.get(key, "").strip():
            continue
        sentences = _sentences(out[key])
        orders = [
            s
            for s in sentences
            if not EARLIER_RECORD_LEAD.match(s.text)
            and not _RECORD_OR_ENCOUNTER_LEAD.match(s.text)
            and _is_order(s.text)
            and (seqs := _cited_encounters(s.text, segment_encounters))
            and max(seqs) == max(last, 1)
        ]
        if not orders:
            continue
        line_count = len(out[key].split("\n"))
        kept = [s for s in sentences if s not in orders]
        out[key] = _render(kept, line_count, emptied=_emptied(out[key], kept)) or _NOT_DISCUSSED
        moved.extend(s.text.strip() for s in orders)
    if not moved:
        return
    body = out.get(plan_key, "")
    # A dose change says what it changed from, as it would have under the plan.
    lead = _with_dose_origin(" ".join(moved), changes)
    out[plan_key] = (
        lead if not body.strip() or _PLACEHOLDER_TEXT.match(body) else f"{lead} {body.strip()}"
    )


#: Round 15 #2 — a question: a "?" after a word ("…the office?"), never a leading "? Angina" (the
#: clinical query shorthand).
_QUESTION = re.compile(r"[A-Za-z0-9)'’\"”]\s*\?")
#: An utterance's conversational lead — an answer word or a vocative followed by its punctuation
#: ("Yes! …", "No, nothing like that", "Doctor, should he …"), a citation the post-pass wrote after
#: the word included ("Yes [S65 E2]!"). "No fever" (no punctuation) is a clinical negative and is
#: not one.
_CONVERSATIONAL_LEAD = re.compile(
    r"^\s*(?:yes|yeah|yep|okay|ok|no|nope|doctor|dr|sir|madam)\b\.?\s*(?P<cite>\[[^\]]*\]\s*)?"
    r"[,!.:;]\s*",
    re.IGNORECASE,
)
#: A transcript line a patient-side speaker said (the patient, or a companion on the patient mic).
_PATIENT_SIDE_LINE = re.compile(
    r"^\s*\[(?P<label>[SA]\d+)[^\]]*\b(?:patient|companion|relative|family|wife|husband|mother|"
    r"father|son|daughter|carer|caregiver|attendant)\b",
    re.IGNORECASE,
)
_PLAN_TITLE = re.compile(r"\bplan\b", re.IGNORECASE)


def _patient_side_labels(plan: NotePlanV1) -> frozenset[str]:
    """The labels of the transcript lines a patient-side speaker said."""
    return frozenset(
        m.group("label")
        for block in plan.blocks
        if block.role in ("encounter_transcript", "attachment_transcript")
        for row in block.content.splitlines()
        if (m := _PATIENT_SIDE_LINE.match(row))
    )


def _without_conversational_quotes(body: str, patient: Collection[str], plan_section: bool) -> str:
    """Round 15 #2 — speech copied as clinical text is not note content (e2e r15 revisit: "Yes!
    After break fast, as the patient said, no stomach upset [S65 E2]" under Treatment History, the
    wife's "Doctor, should he stop going to the office? he climbs those stairs every day? [S68 E2]"
    under the plan). An utterance is the sentences of a line up to the citation that closes them.
    One that cites only patient-side lines and asks a question goes whole. Its answer word or
    vocative lead goes too: standing alone ("Yes!") it takes the utterance it opens with it —
    nothing here can tell what a bare "Yes" answered — and before a statement ("No, no family
    history of heart disease", "Doctor, he gets breathless at night") only the lead goes, the
    statement keeping its own words. A question that cites a transcript line goes from any
    section, and a plan section keeps no question at all. A reported statement ("Patient admits to
    not being careful with sweets [S59 E2]") and a leading "? Angina" stay."""
    if not body.strip() or (
        "?" not in body
        and not any(
            _CONVERSATIONAL_LEAD.match(piece) for piece in _SENTENCE_SPLIT.split(body) if piece
        )
    ):
        return body
    sentences = _sentences(body)
    # Each sentence's utterance: it and the following sentences of its line up to the first cited.
    groups: list[list[int]] = []
    current: list[int] = []
    for index, sentence in enumerate(sentences):
        if current and sentences[current[-1]].line != sentence.line:
            groups.append(current)
            current = []
        current.append(index)
        if _CITATION.search(sentence.text):
            groups.append(current)
            current = []
    if current:
        groups.append(current)
    dropped: set[int] = set()
    changed = False
    opened: tuple[int, frozenset[str]] | None = None  # (line, cites) of a bare answer's utterance
    for group in groups:
        texts = [_ANY_BRACKET.sub(" ", sentences[i].text).strip() for i in group]
        cites = frozenset(
            label
            for i in group
            for body_ in _CITATION.findall(sentences[i].text)
            for label in _TRANSCRIPT_LABEL.findall(body_)
        )
        patient_only = bool(cites) and cites <= set(patient)
        line = sentences[group[0]].line
        if opened is not None and opened[0] == line and patient_only and cites <= opened[1]:
            dropped.update(group)
            continue
        opened = None
        questions = {i for i, text in zip(group, texts, strict=True) if _QUESTION.search(text)}
        lead = _CONVERSATIONAL_LEAD.match(sentences[group[0]].text)
        if patient_only and questions:
            dropped.update(group)
        elif patient_only and lead is not None:
            first = sentences[group[0]]
            rest = first.text[lead.end() :]
            if not _ANY_BRACKET.sub(" ", rest).strip(" .!"):
                dropped.update(group)
                opened = (line, cites)
                continue
            if lead.group("cite") and not _CITATION.search(rest):
                rest = re.sub(r"\s*([.!]?)$", rf" {lead.group('cite').strip()}\1", rest, count=1)
            first.text = _capitalised(rest)
            changed = True
        elif plan_section or cites:
            dropped.update(questions)
    if not dropped and not changed:
        return body
    kept = [s for i, s in enumerate(sentences) if i not in dropped]
    return _render(kept, len(body.split("\n")), emptied=_emptied(body, kept)) or _NOT_DISCUSSED


def _conversational_quotes_out(plan: NotePlanV1, out: dict[str, str], keys: Sequence[str]) -> None:
    patient = _patient_side_labels(plan)
    for key in keys:
        if key in out:
            title = plan.heading_title(key)
            out[key] = _without_conversational_quotes(
                out[key], patient, bool(_PLAN_TITLE.search(title))
            )


#: Round 17 F4 — an answer word or acknowledgement a doctor's utterance opens with ("Fine, at a
#: vastet in ten milligrams …", "Yes, it is safe with …"), alone or before its statement.
_ANSWER_LEAD = re.compile(
    r"^\s*(?:yes|yeah|yep|okay|ok|fine|good|right|alright|sure|great|no)\b\s*[,!.:;]\s*",
    re.IGNORECASE,
)
#: A reply's subject is the question it answers: "it is safe with …".
_REPLY_SUBJECT = re.compile(r"^\s*(?:it|that|this|they|those)\b", re.IGNORECASE)
#: How much of a statement its cited line says word for word for it to be that line's echo.
_ECHO_COPY = 0.8


def _echo_of(text: str, labels: Collection[str], lines: Mapping[str, _SpokenLine]) -> bool:
    """``text`` is its cited lines word for word (four in five of its words)."""
    tokens = _tokens(_normalise(_ANY_BRACKET.sub(" ", text)))
    said = {word for label in labels if label in lines for word in lines[label].vocab.words}
    return len(tokens) >= 2 and sum(token in said for token in tokens) >= _ECHO_COPY * len(tokens)


#: TASK-1092 lane NOTE F4 — a medications / treatment section: a reply there is read as a drug fact.
_MEDICATION_TITLE = re.compile(r"\bmedications?\b|\bmedicines?\b|\btreatment\b", re.IGNORECASE)
#: How many sentences of one line an utterance reaches to the citation that closes it.
_UTTERANCE_MAX_SENTENCES = 3


#: TASK-1092 w6a F4 — an answer or acknowledgement quoted as advice: "The patient was advised,
#: 'Fine, at a vastet in ten milligrams at night' [S25 E1]." (e2e r20 encounter 1, Medications).
_ADVICE_FRAMED_QUOTE = re.compile(
    r"^(?P<marker>\s*(?:[-*•–—]+\s*)?)(?:the\s+)?patient\s+(?:was|is)\s+(?:advised|told|informed)"
    r"\s*(?:that\s*)?,?\s*[\"'‘“](?P<quote>[^\"'’”]+)[\"'’”]\s*(?P<tail>.*)$",
    re.IGNORECASE | re.DOTALL,
)


_ADVICE_FRAME = re.compile(r"\bpatient\s+(?:was|is)\s+(?:advised|told|informed)\b", re.IGNORECASE)


def _unframed_answer_quotes(body: str) -> str:
    """TASK-1092 w6a F4 — a quoted answer or acknowledgement ("Fine, …", "Yes, …") is not advice:
    the "The patient was advised," frame goes and the quote is read as the answer it is (the answer
    rules below then decide it), its words and citation unchanged."""
    if not body.strip() or not _ADVICE_FRAME.search(body):
        return body
    sentences = _sentences(body)
    changed = False
    for sentence in sentences:
        m = _ADVICE_FRAMED_QUOTE.match(sentence.text)
        if m is None or not _ANSWER_LEAD.match(m.group("quote")):
            continue
        quote = m.group("quote").strip().rstrip(".")
        tail = m.group("tail").strip()
        sentence.text = f"{m.group('marker')}{quote}{' ' + tail if tail else '.'}"
        changed = True
    return _render(sentences, len(body.split("\n"))) if changed else body


def _without_answer_echoes(
    body: str, lines: Mapping[str, _SpokenLine], medication_section: bool = False
) -> str:
    """Round 17 F4 — speech copied as clinical text (e2e r16 e1 Medications: "Fine. At a vastet in
    ten milligrams at night [S22 E1]", "Yes, it is safe with Metformin and Atorvastatin [S41 E1]").
    An answer word ("Fine.", "Yes,") before a cited statement — the doctor's too, round 15 took the
    patient's — goes. The statement it opened is the transcript's words: when it is a reply ("it
    is safe with …", its subject the question it answers), or every number it states another
    sentence of the section states (the ASR's "at a vastet in ten milligrams" beside "Atorvastatin
    10 mg at night [S19 E1]"), it goes with it; otherwise it stays, its citation with it.

    TASK-1092 lane NOTE F4 (e2e r17 rerun) — "Yes, it is safe with Metformin and Atorvastatin. Take
    it after breakfast [S42 E1]." under Treatment History: the citation closes the utterance's LAST
    sentence, so the reply's own sentence cited nothing and stayed. An utterance is read up to the
    citation that closes it (its line's next sentences, at most three in all) and goes whole when it
    echoes its line. In a medications / treatment section a reply without its answer word ("It is
    safe with …") is the same echo and goes too."""
    body = _unframed_answer_quotes(body)
    if not body.strip() or not any(
        _ANSWER_LEAD.match(piece) or (medication_section and _REPLY_SUBJECT.match(piece))
        for piece in _SENTENCE_SPLIT.split(body)
        if piece
    ):
        return body
    sentences = _sentences(body)
    dropped: set[int] = set()
    changed = False
    for at, sentence in enumerate(sentences):
        if at in dropped:
            continue
        lead = _ANSWER_LEAD.match(sentence.text)
        bare_reply = lead is None and medication_section and _REPLY_SUBJECT.match(sentence.text)
        if lead is None and not bare_reply:
            continue
        rest = sentence.text[lead.end() :] if lead is not None else sentence.text
        target = at
        if not _ANY_BRACKET.sub(" ", rest).strip(" .!"):
            # A bare "Fine." answers what the next sentence of its line states.
            following = at + 1
            if (
                _CITATION.search(rest)
                or following >= len(sentences)
                or sentences[following].line != sentence.line
            ):
                continue
            target, rest = following, sentences[following].text
        labels = {
            label for body_ in _CITATION.findall(rest) for label in _TRANSCRIPT_LABEL.findall(body_)
        }
        group = [target]
        utterance = rest
        if not labels and not _CITATION.search(rest):
            # Lane NOTE F4 — the citation closes a later sentence of the same utterance.
            following = target + 1
            while (
                following < len(sentences)
                and sentences[following].line == sentence.line
                and len(group) < _UTTERANCE_MAX_SENTENCES
            ):
                group.append(following)
                utterance = f"{utterance} {sentences[following].text}"
                if _CITATION.search(sentences[following].text):
                    labels = {
                        label
                        for body_ in _CITATION.findall(sentences[following].text)
                        for label in _TRANSCRIPT_LABEL.findall(body_)
                    }
                    break
                following += 1
        if not labels:
            continue
        if bare_reply and not _echo_of(utterance, labels, lines):
            continue
        # TASK-1092 w6a F4 — an answer about drug safety is counselling: it is moved, word for
        # word, to the education section (``_safety_answers_to_counselling``), never dropped here.
        if _DRUG_SAFETY.search(_ANY_BRACKET.sub(" ", utterance)):
            if lead is not None:
                sentences[target].text = _capitalised(rest)
                changed = True
            continue
        if target != at:
            dropped.add(at)
        others = [
            s.text for i, s in enumerate(sentences) if i not in (at, *group) and i not in dropped
        ]
        numbers = [t for t in _tokens(_normalise(_ANY_BRACKET.sub(" ", rest))) if _NUMBER.match(t)]
        stated = {t for text in others for t in _tokens(_normalise(_ANY_BRACKET.sub(" ", text)))}
        if _echo_of(utterance, labels, lines) and (
            _REPLY_SUBJECT.match(rest) or (numbers and all(n in stated for n in numbers))
        ):
            dropped.update(group)
        elif lead is not None:
            sentences[target].text = _capitalised(rest)
        else:
            continue
        changed = True
    if not changed:
        return body
    kept = [s for i, s in enumerate(sentences) if i not in dropped]
    return _render(kept, len(body.split("\n")), emptied=_emptied(body, kept)) or _NOT_DISCUSSED


def _answer_echoes_out(
    plan: NotePlanV1, out: dict[str, str], keys: Sequence[str], texts: Mapping[str, list[str]]
) -> None:
    lines = {line.label.split()[0]: line for line in _spoken_lines(plan, texts)}
    for key in keys:
        if key in out:
            medication = bool(_MEDICATION_TITLE.search(plan.heading_title(key)))
            out[key] = _without_answer_echoes(out[key], lines, medication)


#: TASK-1092 w6a F4 — how many lines back an answer is read to the patient's question.
_ANSWER_LOOKBACK = 3
#: TASK-1092 w3b F4 — a statement about whether drugs may be taken together.
_DRUG_SAFETY = re.compile(
    r"\b(?:un)?safe\b[^.]*?\b(?:with|together|to\s+take)\b|\binteract\w*", re.IGNORECASE
)


def _answers_a_patient_question(
    labels: Collection[str],
    order: Sequence[str],
    spoken: Mapping[str, _SpokenLine],
    patient: Collection[str],
) -> bool:
    """A cited line is a patient-side question, or the line right after one (its answer)."""
    for label in labels:
        if label not in spoken:
            continue
        at = order.index(label)
        candidates = [label]
        # TASK-1092 w6a F4 — the answer may follow the clinician's own "Yes" on a line of its own
        # (e2e r20: S45 "Is Aspirin safe with my other tablets?", S46 "Yes", S47 "It is safe with
        # metformin and atorvastatin"): read back over the clinician's lines to the question.
        back = at - 1
        while back >= 0 and at - back <= _ANSWER_LOOKBACK:
            candidates.append(order[back])
            if order[back] in patient:
                break
            back -= 1
        for candidate in candidates:
            if candidate in patient and "?" in spoken[candidate].text:
                return True
    return False


def _safety_answers_to_counselling(
    plan: NotePlanV1, out: dict[str, str], keys: Sequence[str], texts: Mapping[str, list[str]]
) -> None:
    """TASK-1092 w3b F4 — e2e r18 encounter 1 Treatment History: "Metformin and Atorvastatin are
    safe with Aspirin [S42 E1]", the doctor's answer to "Is Aspirin safe with my other tablets?",
    reworded so no answer-echo rule saw it. An answer to the patient's question about drug safety is
    counselling, not a medication fact: in a medications / treatment section it moves to the
    education / counselling section (written once), or goes when the note has none."""
    lines = _spoken_lines(plan, texts)
    spoken = {line.label.split()[0]: line for line in lines}
    order = [line.label.split()[0] for line in lines]
    patient = _patient_side_labels(plan)
    home = next((k for k in keys if _CONSENT_TITLE.search(plan.heading_title(k))), None)
    # TASK-1092 w6a F4 — moved word for word, never dropped: with no education / counselling
    # section to take it, the answer stays where it is.
    if home is None:
        return
    moved: list[str] = []
    for key in keys:
        title = plan.heading_title(key)
        if key == home or not _MEDICATION_TITLE.search(title) or not out.get(key, "").strip():
            continue
        sentences = _sentences(out[key])
        gone: list[_Sentence] = []
        groups: list[str] = []
        for at, sentence in enumerate(sentences):
            if sentence in gone or not _DRUG_SAFETY.search(_ANY_BRACKET.sub(" ", sentence.text)):
                continue
            # TASK-1092 w6a F4 — the utterance runs to the citation that closes it ("It is safe
            # with Metformin and Atorvastatin. Take it after breakfast [S42 E1].").
            group = [sentence]
            following = at + 1
            while (
                not _CITATION.search(group[-1].text)
                and following < len(sentences)
                and sentences[following].line == sentence.line
                and len(group) < _UTTERANCE_MAX_SENTENCES
            ):
                group.append(sentences[following])
                following += 1
            labels = {
                label
                for member in group
                for body_ in _CITATION.findall(member.text)
                for label in _TRANSCRIPT_LABEL.findall(body_)
            }
            if labels and _answers_a_patient_question(labels, order, spoken, patient):
                gone.extend(group)
                groups.append(" ".join(member.text.strip() for member in group))
        if not gone:
            continue
        kept = [s for s in sentences if s not in gone]
        out[key] = _render(kept, len(out[key].split("\n")), emptied=_emptied(out[key], kept)) or (
            _NOT_DISCUSSED
        )
        moved.extend(text for text in groups if text not in moved)
    if not moved:
        return
    body = out.get(home, "")
    stated = {_key(s.text) for s in _sentences(body)}
    new = [text for text in moved if _key(text) not in stated]
    if not new:
        return
    lead = " ".join(new)
    out[home] = (
        lead if not body.strip() or _PLACEHOLDER_TEXT.match(body) else f"{body.rstrip()} {lead}"
    )


# --- TASK-1092 lane NOTE (e2e round 17 rerun) ------------------------------------------------------

#: X5 — a patient-report lead: "Patient reports …", "The patient complained of …".
_PATIENT_REPORT_LEAD = re.compile(
    r"^(?:the\s+)?patient\s+(?:reports?|reported|complains?\s+of|complained\s+of|"
    r"experiences?|experienced|describes?|described|notes?|noted|has|had)\s+",
    re.IGNORECASE,
)
#: X5 — wording that makes a statement a WARNING about a drug, not an observed event.
_SIDE_EFFECT_WARNING = re.compile(
    r"\b(?:side[\s-]?effects?|adverse\s+(?:effects?|reactions?)|potential(?:ly)?|possible|"
    r"possibly|may\s+(?:cause|occur|happen)|can\s+(?:cause|occur|happen)|expected)\b",
    re.IGNORECASE,
)
#: X5 — a transcript line a clinician said.
_CLINICIAN_LINE = re.compile(
    r"^\s*\[(?P<label>[SA]\d+)[^\]]*\b(?:doctor|dr|clinician|physician|consultant|nurse)\b",
    re.IGNORECASE,
)
#: X5 — where counselling is written: education first, then the plan.
_COUNSELLING_HOMES = (r"\beducation\b|\bcounsel", r"\bconsent\b", r"\bplan\b(?!.*\bprevious)")


def _clinician_labels(plan: NotePlanV1) -> frozenset[str]:
    return frozenset(
        m.group("label")
        for block in plan.blocks
        if block.role in ("encounter_transcript", "attachment_transcript")
        for row in block.content.splitlines()
        if (m := _CLINICIAN_LINE.match(row))
    )


def _clinician_back_to_me(plan: NotePlanV1) -> frozenset[str]:
    """TASK-1092 w6a R20-7 — the clinician lines that say "come back to me"."""
    return frozenset(
        m.group("label")
        for block in plan.blocks
        if block.role in ("encounter_transcript", "attachment_transcript")
        for row in block.content.splitlines()
        if (m := _CLINICIAN_LINE.match(row)) and _BACK_TO_ME.search(_strip_lead_label(row))
    )


def _spoken_third_person(plan: NotePlanV1, raw: str, labels: Sequence[str]) -> str:
    """TASK-1092 w6a R20-7 — a transcript line written back into the note, in the third person, read
    as the speaker of the lines it will cite (e2e r20: the restored "Please come back to me today
    with the results" became "… to them …")."""
    cites = f" [{', '.join(labels)}]"
    clinician = _clinician_labels(plan)
    if _by_clinician(labels, clinician):
        raw = _clinician_action(raw)
    converted = _third_person_sentence(f"{raw}{cites}", clinician, _clinician_back_to_me(plan))
    return converted[: -len(cites)] if converted.endswith(cites) else converted


def _counselling_out_of_symptoms(
    plan: NotePlanV1, out: dict[str, str], keys: Sequence[str]
) -> None:
    """X5 (e2e r17 rerun, New Findings & Complications): "Patient reports mild ankle swelling or
    dizziness as a potential side effect of amlodipine, which is expected initially [S72 E2]." — the
    doctor's counselling ("Some people get mild ankle swelling or dizziness at first. If it is bad,
    call the clinic") recorded as a symptom. A "Patient reports …" sentence worded as a side-effect
    warning, every cited line of which a clinician said, is advice: written "Patient counselled
    about …" and moved to the education / consent section (else the plan), or rephrased in place
    when the template has neither. A side effect the PATIENT's own line reports stays a finding."""
    clinician = _clinician_labels(plan)
    if not clinician:
        return
    home = _home(plan, keys, _COUNSELLING_HOMES)
    for key in keys:
        title = plan.heading_title(key)
        if (
            not out.get(key, "").strip()
            or not (_FINDINGS_TITLE.search(title) or _ILLNESS_TITLE.search(title))
            or _CONSENT_TITLE.search(title)
            or _PLAN_TITLE.search(title)
        ):
            continue
        body = out[key]
        line_count = len(body.split("\n"))
        sentences = _sentences(body)
        kept: list[_Sentence] = []
        moved: list[str] = []
        for sentence in sentences:
            marker = _LIST_MARKER.match(sentence.text)
            head = marker.group(0) if marker else ""
            text = sentence.text[len(head) :]
            lead = _PATIENT_REPORT_LEAD.match(text)
            cites = {
                label
                for body_ in _CITATION.findall(text)
                for label in _TRANSCRIPT_LABEL.findall(body_)
            }
            if (
                lead is None
                or not _SIDE_EFFECT_WARNING.search(_ANY_BRACKET.sub(" ", text))
                or not cites
                or not cites <= clinician
            ):
                kept.append(sentence)
                continue
            advice = f"Patient counselled about {text[lead.end() :]}"
            if home is None or home == key:
                sentence.text = f"{head}{advice}"
                kept.append(sentence)
            else:
                moved.append(advice)
        if not moved and kept == sentences and all(s.text for s in kept):
            out[key] = _render(kept, line_count)
            continue
        out[key] = _render(kept, line_count, emptied=_emptied(body, kept)) or _NOT_DISCUSSED
        if home is not None and moved:
            for advice in moved:
                out[home] = _insert(out.get(home, ""), advice)


def _without_false_no_change_claims(body: str) -> str:
    """X2 (e2e r17 rerun, Review of Previous Plan & Adherence): "No changes to the plan were made
    based on Encounter 2." though this visit raised metformin and started amlodipine. Called only
    when this visit changed a dose (``no_change_claims.plan_changed_today``): the claim goes."""
    if not body.strip():
        return body
    sentences = _sentences(body)
    kept = [s for s in sentences if not is_no_change_claim(s.text)]
    if len(kept) == len(sentences):
        return body
    return _render(kept, len(body.split("\n")), emptied=_emptied(body, kept)) or _NOT_DISCUSSED


#: N7 — a clause's cited lines state less than this share of its content words …
_RECITE_SUPPORTED = 1 / 3
#: … and lines of an EARLIER encounter state at least this share.
_RECITE_HELD = 0.6
_RECITE_MIN_WORDS = 4
#: A line adds itself to the new citation only when it states this many more of the clause's words.
_RECITE_MIN_GAIN = 2
_CLAUSE_OPENING = re.compile(r"^[\s.!?;,]*")


def _content_tokens(text: str) -> list[str]:
    return [
        token
        for token in _tokens(_normalise(_ANY_BRACKET.sub(" ", text)))
        if _NUMBER.match(token) or _content_word(token)
    ]


def _supporting_lines(
    tokens: Sequence[str], lines: Sequence[_SpokenLine]
) -> tuple[list[_SpokenLine], int]:
    """The lines (at most the stored cap, greedy, each adding two words or more) that state the most
    of ``tokens``, in transcript order, and how many of ``tokens`` they state."""
    uncovered = set(range(len(tokens)))
    pool = list(lines)
    chosen: list[_SpokenLine] = []
    while pool and len(chosen) < _MAX_STORED_CITATION_LABELS:
        gains = [(sum(c.vocab.has(tokens[i]) for i in uncovered), c) for c in pool]
        best_gain, best = max(gains, key=lambda pair: pair[0])
        if best_gain < _RECITE_MIN_GAIN:
            break
        chosen.append(best)
        pool = [c for c in pool if c is not best]
        uncovered = {i for i in uncovered if not best.vocab.has(tokens[i])}
    order = {id(line): at for at, line in enumerate(lines)}
    chosen.sort(key=lambda c: order[id(c)])
    return chosen, len(tokens) - len(uncovered)


def _cited_by_sentence(core: str, lines: Sequence[_SpokenLine]) -> str:
    """``core`` (a run of sentences, its old citation taken off) with each sentence citing the lines
    that state it; a sentence no line states takes the next sentence's citation, and the last
    sentence carries what is left, so every sentence stays cited. Stops are kept as written."""
    stop = re.search(r"(?<![A-Z])[.!?]+$", core)
    tail = stop.group(0) if stop else ""
    body = core[: len(core) - len(tail)].rstrip()
    pieces: list[tuple[str, str]] = []  # (sentence, the stop and space written after it)
    start = 0
    for end in _CLAUSE_SENTENCE_END.finditer(body):
        pieces.append((body[start : end.start()], end.group(0)))
        start = end.end()
    pieces.append((body[start:], tail))
    out = ""
    labels: list[str] = []
    for at, (piece, after) in enumerate(pieces):
        chosen, _held = _supporting_lines(_content_tokens(piece), lines)
        labels.extend(c.label for c in chosen if c.label not in labels)
        if (chosen or at == len(pieces) - 1) and labels:
            out += f"{piece} [{', '.join(labels[:_MAX_STORED_CITATION_LABELS])}]{after}"
            labels = []
        else:
            out += f"{piece}{after}"
    return out


def _recited_earlier_encounter(
    body: str, spoken_lines: Sequence[_SpokenLine], times: Mapping[int, str | None]
) -> str:
    """N7 (e2e r17 rerun, the whole regenerate's Presenting Complaints & Updates): "The patient
    reported a tightness in the chest for the last two days … Sometimes they felt a little short of
    breath with it [S58 E2]." — encounter 1's complaint, cited to encounter 2's "A little better. I
    have not climbed stairs since then". A cited clause (the text since the previous citation) whose
    cited lines state less than a third of its content words, while lines of an EARLIER encounter
    state 60% or more, is that encounter's: re-cited to those lines (the stored cap) and labelled
    ``Encounter N (<time>): …``. A clause its lines do support, one of the same encounter (an
    answer cited to its question), and one already naming an encounter or a record stay.

    TASK-1092 w3b N5 — the cited encounter is searched FIRST: when its own other lines state 60% or
    more, the clause is re-cited to them with no lead; only a clause no line of it supports is an
    earlier encounter's."""
    last = max(times, default=0)
    if last < 2 or not body.strip():
        return body
    by_label = {line.label.split()[0]: line for line in spoken_lines}
    changed = False
    rendered: list[str] = []
    for line in body.split("\n"):
        current = ""
        for text, run, _labels in _clauses(line):
            if not run:
                current += text
                continue
            cited = [
                by_label[label]
                for body_ in _CITATION.findall(run)
                for label in _TRANSCRIPT_LABEL.findall(body_)
                if label in by_label
            ]
            seqs = [c.seq for c in cited if c.seq is not None]
            tokens = _content_tokens(text)
            if (
                not cited
                or len(seqs) != len(cited)
                or len(tokens) < _RECITE_MIN_WORDS
                or _NAMES_ENCOUNTER.search(text)
                or _RECORD_OR_ENCOUNTER_LEAD.search(text)
            ):
                current += text + run
                continue
            opening = _CLAUSE_OPENING.match(text)
            prefix = opening.group(0) if opening else ""
            core = text[len(prefix) :]
            # TASK-1092 w4a N5 — a clause citing today's line AND an earlier encounter's (e2e r19
            # v2: "Patient reports tightness in chest when climbing stairs to the second floor,
            # lasting maybe five minutes and going away when sitting down [S53 E2, S9 E1]") is read
            # on today's cited lines alone: when they state less than a third of it and the earlier
            # encounter's lines hold it, it is that encounter's — re-cited and labelled.
            if len(set(seqs)) > 1:
                today_cited = [c for c in cited if c.seq == max(seqs)]
                today_support = _Vocab(token for c in today_cited for token in c.vocab.words)
                if sum(today_support.has(t) for t in tokens) < _RECITE_SUPPORTED * len(tokens):
                    earlier = [c for c in spoken_lines if c.seq is not None and c.seq < max(seqs)]
                    chosen, held = _supporting_lines(tokens, earlier)
                    if chosen and held >= _RECITE_HELD * len(tokens):
                        seq = max(c.seq for c in chosen if c.seq is not None)
                        current += prefix + _with_lead(
                            _cited_by_sentence(core.rstrip(), [c for c in earlier if c.seq == seq]),
                            _encounter_lead(seq, times),
                        )
                        changed = True
                        continue
            support = _Vocab(token for c in cited for token in c.vocab.words)
            if sum(support.has(t) for t in tokens) >= _RECITE_SUPPORTED * len(tokens):
                current += text + run
                continue
            # TASK-1092 w3b N5 — the cited encounter's own lines first: a line of today cited to
            # the wrong line of today is re-cited, never labelled as an earlier encounter (e2e r18:
            # "There was only a little tightness when walking fast …" is S58 E2, not encounter 1).
            own = [c for c in spoken_lines if c.seq == max(seqs) and all(c is not d for d in cited)]
            mine, held = _supporting_lines(tokens, own)
            if mine and held >= _RECITE_HELD * len(tokens):
                current += prefix + _cited_by_sentence(core.rstrip(), own)
                changed = True
                continue
            earlier = [c for c in spoken_lines if c.seq is not None and c.seq < min(seqs)]
            chosen, held = _supporting_lines(tokens, earlier)
            if not chosen or held < _RECITE_HELD * len(tokens):
                current += text + run
                continue
            seq = max(c.seq for c in chosen if c.seq is not None)
            current += prefix + _with_lead(
                _cited_by_sentence(core.rstrip(), [c for c in earlier if c.seq == seq]),
                _encounter_lead(seq, times),
            )
            changed = True
        rendered.append(current)
    return "\n".join(rendered) if changed else body


#: TASK-1092 w4a N5 — an encounter lead at a sentence's start: ``Encounter 1 (<time>): ``.
_ENCOUNTER_SENTENCE_LEAD = re.compile(
    r"^(?P<marker>\s*(?:[-*•–—]+\s*)?)encounter\s+(?P<seq>\d+)(?:\s*\([^)]*\))?\s*:\s*",
    re.IGNORECASE,
)


def _uncited_into_encounter_block(
    body: str, spoken_lines: Sequence[_SpokenLine], times: Mapping[int, str | None]
) -> str:
    """TASK-1092 w4a N5 (e2e r19 v1, Presenting Complaints & Updates): "For the last two days the
    patient has had a tightness in their chest, which comes when the patient climbed the stairs to
    their office on the second floor. Encounter 1 (…): It lasts maybe five minutes …" — encounter
    1's opening, uncited, written BEFORE its encounter's label, so it read as today's. An uncited
    sentence right before an ``Encounter N (…):`` sentence, that encounter's lines hold (60% or more
    of its words) and more than today's lines do, is that encounter's: it goes under the label,
    first, cited to the lines that state it."""
    last = max(times, default=0)
    if last < 2 or not body.strip():
        return body
    line_count = len(body.split("\n"))
    sentences = _sentences(body)
    changed = False
    for at, sentence in enumerate(sentences):
        after = sentences[at + 1] if at + 1 < len(sentences) else None
        lead = _ENCOUNTER_SENTENCE_LEAD.match(after.text) if after is not None else None
        tokens = _content_tokens(sentence.text)
        if (
            after is None
            or lead is None
            or after.line != sentence.line
            or _CITATION.search(sentence.text)
            or _RECORD_OR_ENCOUNTER_LEAD.match(sentence.text)
            or int(lead.group("seq")) >= last
            or len(tokens) < _RECITE_MIN_WORDS
        ):
            continue
        seq = int(lead.group("seq"))
        theirs = [line for line in spoken_lines if line.seq == seq]
        chosen, held = _supporting_lines(tokens, theirs)
        _today, held_today = _supporting_lines(
            tokens, [line for line in spoken_lines if line.seq == last]
        )
        if not chosen or held < _RECITE_HELD * len(tokens) or held <= held_today:
            continue
        # Labelled like the sentence after it: the one-label-per-block rule
        # (``_record_label_once``) then writes the label once, on this sentence.
        sentence.text = f"{lead.group(0)}{_cited_by_sentence(sentence.text.rstrip(), chosen)}"
        changed = True
    return _render(sentences, line_count) if changed else body


#: TASK-1092 w5a N-R19-8 — the most words an orphan fragment of a line has ("Do not wait").
_FRAGMENT_MAX_WORDS = 4


def _fragment_lines(text: str, by_label: Mapping[str, _SpokenLine]) -> list[_SpokenLine] | None:
    """The transcript lines a short sentence cites, when it is a FRAGMENT of each (its words written
    in the line, the line saying more); ``None`` otherwise."""
    labels = _labels(text)
    if not labels or not all(label in by_label for label in labels) or _names_a_group(text):
        return None
    core = _normalise(_CITATION.sub(" ", text)).strip(" .!?;,")
    words = re.findall(r"[a-z0-9']+", core)
    if not words or len(words) > _FRAGMENT_MAX_WORDS:
        return None
    lines = [by_label[label] for label in labels]
    if not all(contains(line.text, core) and len(line.text) > len(core) + 10 for line in lines):
        return None
    return lines


def _orphan_fragments_joined(
    plan: NotePlanV1,
    out: dict[str, str],
    keys: Sequence[str],
    spoken_lines: Sequence[_SpokenLine],
) -> None:
    """TASK-1092 w5a N-R19-8 (e2e r19 rerun, encounter 1): the plan wrote the safety net "… go
    straight to the emergency department [S36 E1]." and Patient Education & Consent was left with
    "Do not wait [S36 E1]." — the rest of S36, orphaned when its sentence went to the plan. A short
    sentence (four words at most) that is only a fragment of the line it cites, when another
    section's sentence cites that same line, joins that sentence ("… department. Do not wait [S36
    E1].") and leaves its own section; nothing else of the section changes."""
    by_label = {line.label: line for line in spoken_lines}
    if not by_label:
        return
    for key in keys:
        if key not in out or not out[key].strip():
            continue
        line_count = len(out[key].split("\n"))
        sentences = _sentences(out[key])
        kept: list[_Sentence] = []
        moved = False
        for sentence in sentences:
            lines = _fragment_lines(sentence.text, by_label)
            if lines is None or not _join_fragment(out, keys, key, sentence.text, lines):
                kept.append(sentence)
                continue
            moved = True
        if moved:
            out[key] = _render(kept, line_count, emptied=_emptied(out[key], kept)) or _NOT_DISCUSSED


def _join_fragment(
    out: dict[str, str],
    keys: Sequence[str],
    own: str,
    fragment: str,
    lines: Sequence[_SpokenLine],
) -> bool:
    """Writes ``fragment`` onto the first sentence of ANOTHER section (of ``keys``) citing every one
    of its lines whose words those lines state; whether one was found."""
    labels = {line.label for line in lines}
    core = re.sub(r"\s+", " ", _CITATION.sub(" ", fragment)).strip(" .!?;,")
    for key in keys:
        text = out.get(key, "")
        if key == own or not text.strip() or contains(_normalise(text), _normalise(core)):
            continue
        line_count = len(text.split("\n"))
        sentences = _sentences(text)
        for sentence in sentences:
            if not labels <= set(_labels(sentence.text)):
                continue
            tokens = _restating_tokens(sentence.text)
            if not tokens or not all(line.vocab.covers(tokens) for line in lines):
                continue
            cited = _CITED_TAIL.match(sentence.text)
            if cited is None or not cited.group("cites"):
                continue
            head = cited.group("text").rstrip().rstrip(".;,")
            sentence.text = f"{head}. {_capitalised(core)} {cited.group('cites').strip()}" + (
                cited.group("tail") or "."
            )
            out[key] = _render(sentences, line_count)
            return True
    return False


def _todays_lines_out_of_encounter_block(
    body: str, spoken_lines: Sequence[_SpokenLine], times: Mapping[int, str | None]
) -> str:
    """TASK-1092 w5a N5 (e2e r19 rerun whole regenerate, Presenting Complaints & Updates):
    "Encounter 1 (…): For the last two days … [S5 E1]. It lasts … [S5 E1, S7 E1]. A little better
    since not climbing stairs since this morning, … [S52 E2], but still noted some chest tightness
    [S51 E2]." — today's lines read as encounter 1's, under its label. After an ``Encounter N (…):``
    lead, a sentence on its line citing only the CURRENT encounter's transcript lines leaves the
    block and is written before the lead — so does one whose FIRST citation is today's (a dose
    change today, "… increased from 500 mg to 1000mg [S63 E2, S16 E1]", cites the earlier line only
    for the dose it changed FROM). One that encounter N's own line states whole (the miscited "Very
    important if the chest pain comes at rest [S85 E2]" of S36 E1) stays, re-cited to that line.
    The block ends at the line's end or the next record / encounter label."""
    last = max(times, default=0)
    if last < 2 or not body.strip() or "encounter" not in body.lower():
        return body
    line_count = len(body.split("\n"))
    sentences = _sentences(body)
    out: list[_Sentence] = []
    changed = False
    block_at: int | None = None  # index in ``out`` of the open block's lead sentence
    block_seq = 0
    line_of_block = -1
    for sentence in sentences:
        if sentence.line != line_of_block:
            block_at = None
        lead = _ENCOUNTER_SENTENCE_LEAD.match(sentence.text)
        if lead is not None and int(lead.group("seq")) < last:
            block_at, block_seq, line_of_block = len(out), int(lead.group("seq")), sentence.line
            out.append(sentence)
            continue
        if lead is not None or _RECORD_OR_ENCOUNTER_LEAD.match(sentence.text):
            block_at = None
            out.append(sentence)
            continue
        labels = [label for label in _labels(sentence.text) if _TRANSCRIPT_LABEL.match(label)]
        first = re.search(r"\bE(\d+)$", labels[0]) if labels else None
        if block_at is None or first is None or int(first.group(1)) != last:
            out.append(sentence)
            continue
        theirs = _lines_restating(sentence.text, [ln for ln in spoken_lines if ln.seq == block_seq])
        if theirs:
            cited = _CITED_TAIL.match(sentence.text)
            core = _CITATION.sub("", cited.group("text") if cited else sentence.text).rstrip()
            tail = (cited.group("tail") if cited else "") or "."
            sentence.text = f"{core} [{', '.join(theirs)}]{tail}"
            out.append(sentence)
            changed = True
            continue
        # Before the block's lead, on its line; the sentence before it (if any) ends the same.
        sentence.separator = " "
        out.insert(block_at, sentence)
        block_at += 1
        changed = True
    return _render(out, line_count) if changed else body


# --- TASK-1094 B2 (local e2e, 2026-10-22): a person no source names ----------------------------

#: A signatory: "Prepared by: Sophia Lee", "Signed by Dr. Sophia Lee.", "Attending physician – Dr X".
#: Read at a line start or after a sentence end, up to the end of its sentence or line.
_SIGNATORY = re.compile(
    r"(?:(?<=^)|(?<=\n)|(?<=[.!?]\s))[ \t]*\**[ \t]*"
    r"(?i:(?:electronically\s+)?(?:prepared|written|signed|reviewed|dictated|documented|authored|"
    r"attested|completed|compiled|recorded|approved|verified)(?:\s+and\s+\w+)?(?:\s+by)?|"
    r"signature|attending(?:\s+(?:physician|doctor|clinician))?|treating\s+(?:physician|doctor)|"
    r"physician|clinician|consultant|provider|doctor)"
    r"[ \t]*\**[ \t]*[:\-\u2013\u2014]?[ \t]*\**[ \t]*"
    r"(?P<who>(?:Dr|Prof|Mr|Mrs|Ms)\.?\s+[A-Z][A-Za-z'\u2019-]+(?:\s+[A-Z][A-Za-z'\u2019-]+){0,3}|"
    r"[A-Z][A-Za-z'\u2019-]+(?:\s+[A-Z][A-Za-z'\u2019-]+){1,3})"
    r"[ \t]*\**[ \t]*\.?[ \t]*(?=\n|$)",
)
#: A titled name in a sentence: "Dr. Sophia Lee", "Mrs Anitha".
_TITLED_NAME = re.compile(
    r"\b(?P<title>Dr|Doctor|Prof|Professor|Mr|Mrs|Ms|Miss|Nurse|Sister)\.?\s+"
    r"(?P<name>[A-Z][A-Za-z'\u2019-]+(?:\s+[A-Z][A-Za-z'\u2019-]+){0,2})"
)
_TITLE_ROLE = {
    "dr": "the doctor",
    "doctor": "the doctor",
    "prof": "the doctor",
    "professor": "the doctor",
    "nurse": "the nurse",
    "sister": "the nurse",
}
_NAME_TITLES = frozenset({"dr", "doctor", "prof", "professor", "mr", "mrs", "ms", "miss"})
#: A signatory naming a place or a service, not a person ("Consultant: Cardiology Clinic").
_INSTITUTION_WORD = re.compile(
    r"\b(?:clinic|hospital|department|dept|unit|centre|center|team|ward|services?|medicine|"
    r"surgery|cardiology|endocrinology|opd|ipd|emergency|laboratory|lab)\b",
    re.IGNORECASE,
)


def _source_name_words(plan: NotePlanV1) -> frozenset[str]:
    """Every word a source states, lower-cased: the transcripts, the clinic records, the results,
    the encounter metadata the gateway composed — never the previous AI draft, whose words are the
    model's own (TASK-1093: "Prepared by: Sophia Lee" carried from one version to the next)."""
    return frozenset(
        word.lower()
        for block in plan.blocks
        if block.role != "draft_ai"
        for word in re.findall(r"[A-Za-z][A-Za-z'\u2019-]*", f"{block.label}\n{block.content}")
    )


def _named_by_sources(who: str, known: Collection[str]) -> bool:
    words = [w.lower() for w in re.findall(r"[A-Za-z][A-Za-z'\u2019-]*", who)]
    names = [w for w in words if w.rstrip(".") not in _NAME_TITLES]
    return bool(names) and all(w in known for w in names)


def _without_invented_people(body: str, known: Collection[str], flag: Callable[[str], None]) -> str:
    """TASK-1094 B2 — a person the note names that no source names (TASK-1093 revisit note:
    "Prepared by: Sophia Lee"). A signatory goes whole; a titled name in a sentence becomes its
    role ("the doctor", "the nurse", "the patient"). A name a transcript line, clinic record or the
    encounter metadata states stays. The section says what was taken out."""
    if not body.strip():
        return body
    removed = False

    def _signatory(m: re.Match[str]) -> str:
        nonlocal removed
        if _INSTITUTION_WORD.search(m.group("who")) or _named_by_sources(m.group("who"), known):
            return m.group(0)
        removed = True
        return ""

    text = _SIGNATORY.sub(_signatory, body)

    def _titled(m: re.Match[str]) -> str:
        nonlocal removed
        if _named_by_sources(m.group("name"), known):
            return m.group(0)
        removed = True
        role = _TITLE_ROLE.get(m.group("title").lower(), "the patient")
        start = m.start() == 0 or bool(re.search(r"(?:^|[.!?\n])\s*$", m.string[: m.start()]))
        return role[0].upper() + role[1:] if start else role

    text = _TITLED_NAME.sub(_titled, text)
    if not removed:
        return body
    flag("Removed a person's name that no transcript line, record or encounter detail states.")
    text = re.sub(r"[ \t]+\n", "\n", text)
    text = re.sub(r"\n{3,}", "\n\n", text).strip()
    return text or _NOT_DISCUSSED


@dataclass
class PostPassResult:
    sections: dict[str, str]
    #: ``ungrounded`` gaps for what the post-pass took out (a citation, an unstated negative).
    gaps: list[CoverageGap] = field(default_factory=list)


# --- TASK-1079 round 12 (local e2e, 2026-10-19) ---------------------------------------------------

#: Round 12 a — "Examination findings are not discussed.": a sentence saying the section's own topic
#: was not discussed is the section's "Not discussed", never a statement about the patient.
_TOPIC_NOT_DISCUSSED = re.compile(
    r"^(?P<subject>(?:[\w'’-]+\s+){1,4}?)(?:is|are|was|were|has\s+been|have\s+been)\s+not\s+"
    r"(?:discussed|documented|mentioned|recorded|stated|detailed|described|available|provided)"
    r"(?:\s+(?:in|during)\s+this\s+(?:consultation|visit|encounter))?\s*[.!]?$",
    re.IGNORECASE,
)
#: Words of such a subject that name no topic of their own ("findings", "any specific details").
_TOPIC_GENERIC = frozenset(
    "the any specific further findings finding details detail information data clinical "
    "particular".split()
)


def _without_topic_not_discussed(body: str, title: str) -> str:
    """Round 12 a — an uncited "<the section's topic> (is/are/was) not discussed." is the section's
    "Not discussed" (e2e r12 v1/v3: "Examination findings are not discussed." under Clinical
    Examination Updates). A subject the heading does not name ("Smoking was not discussed" under a
    personal history) is a statement and stays."""
    if not body.strip() or not re.search(r"\bnot\s+\w+", body, re.IGNORECASE):
        return body
    heading = {_stem(word) for word in _heading_words(title)}
    line_count = len(body.split("\n"))
    sentences = _sentences(body)
    kept: list[_Sentence] = []
    for sentence in sentences:
        text = _LIST_MARKER.sub("", sentence.text).strip()
        m = None if _CITATION.search(text) else _TOPIC_NOT_DISCUSSED.match(text)
        words = (
            [w for w in _heading_words(m.group("subject")) if w not in _TOPIC_GENERIC] if m else []
        )
        if words and all(_stem(word) in heading for word in words):
            continue
        kept.append(sentence)
    if len(kept) == len(sentences):
        return body
    return _render(kept, line_count, emptied=_emptied(body, kept)) or _NOT_DISCUSSED


#: Round 12 a — the heading echoed with the encounter it reviews: "Review of previous plan and
#: adherence from Encounter 1 (2026-10-19 08:29 UTC): ECG was ordered …".
_HEADING_ENCOUNTER_LABEL = re.compile(
    r"(?:^|(?<=[.!?;]))(?P<lead>[ \t]*(?:[-*•–—]+[ \t]*)?)[*_#]*"
    r"(?P<label>[A-Za-z][A-Za-z&/'’ -]{0,80}?)\s+(?:from|in|of|during|at|for)\s+"
    r"(?P<encounter>encounter\s+\d+(?:\s*\([^)]*\))?)[*_]*[ \t]*:[ \t]*",
    re.IGNORECASE | re.MULTILINE,
)


#: TASK-1092 w5a D9 — the same echo with the encounter in brackets: "Review of previous plan
#: (Encounter 1, 2026-10-22 07:20 UTC): …".
_HEADING_BRACKETED_ENCOUNTER = re.compile(
    r"(?:^|(?<=[.!?;]))(?P<lead>[ \t]*(?:[-*•–—]+[ \t]*)?)[*_#]*"
    r"(?P<label>[A-Za-z][A-Za-z&/'’ -]{0,80}?)\s*\(\s*(?P<seq>encounter\s+\d+)"
    r"(?:\s*[,;]\s*(?P<time>[^()]*?))?\s*\)[*_]*[ \t]*:[ \t]*",
    re.IGNORECASE | re.MULTILINE,
)


def _without_heading_encounter_echo(body: str, title: str) -> str:
    """Round 12 a — a heading echo with a "from Encounter N (…)" suffix keeps the encounter lead
    only: "Encounter 1 (<time>): ECG was ordered …". TASK-1092 w5a D9 — also when the encounter is
    written in brackets after it ("Review of previous plan (Encounter 1, <time>): …")."""
    heading = _heading_words(title)
    if len(heading) < 2 or not body.strip() or "encounter" not in body.lower():
        return body

    def _echo(m: re.Match[str]) -> bool:
        words = _heading_words(m.group("label"))
        return len(words) >= 2 and _contiguous_in(words, heading)

    def _strip(m: re.Match[str]) -> str:
        if not _echo(m):
            return m.group(0)
        encounter = re.sub(r"\s+", " ", m.group("encounter"))
        return f"{m.group('lead')}{encounter[0].upper()}{encounter[1:]}: "

    def _strip_bracketed(m: re.Match[str]) -> str:
        if not _echo(m):
            return m.group(0)
        seq = re.sub(r"\s+", " ", m.group("seq"))
        time = (m.group("time") or "").strip()
        return f"{m.group('lead')}{seq[0].upper()}{seq[1:]}{f' ({time})' if time else ''}: "

    body = _HEADING_ENCOUNTER_LABEL.sub(_strip, body)
    return _HEADING_BRACKETED_ENCOUNTER.sub(_strip_bracketed, body)


def _without_current_encounter_mention(body: str, times: Mapping[int, str | None]) -> str:
    """Round 12 a — "These were performed in Encounter 2." on Encounter 2's note: the current
    encounter is the note's own, so naming it narrates the source; the statement stays ("These
    were performed."). An earlier encounter named is information and is left alone."""
    last = max(times, default=0)
    if last < 2 or not re.search(rf"\bencounter\s+{last}\b", body, re.IGNORECASE):
        return body
    mention = re.compile(
        rf"\s+(?:in|during|at)\s+(?:this\s+)?encounter\s+{last}(?:\s*\([^)]*\))?"
        r"(?=(?:\s*\[[^\]]*\])*\s*(?:[.!?;,]|$))",
        re.IGNORECASE | re.MULTILINE,
    )
    return mention.sub("", body)


#: Round 12 b, d — an earlier record written in parentheses inside a sentence.
_PAREN_RECORD = re.compile(r"\(\s*(?=earlier record\b)", re.IGNORECASE)
_AFTER_PAREN = re.compile(r"(?P<cites>(?:\s*\[[^\]]*\])*)\s*(?P<stop>[.!?;,]?)")
#: Round 12 d — the lead that writes a record as today's report.
_REPORT_LEAD = re.compile(
    r"^(?:the\s+)?patient\s+(?:reports?|reported|complains?\s+of|complained\s+of|states?|stated|"
    r"describes?|described|notes?|noted|mentions?|mentioned|has|had)\s+(?:that\s+)?(?=\S)",
    re.IGNORECASE,
)


def _closed(text: str) -> str:
    text = text.rstrip()
    return text if not text or text.endswith((".", "!", "?")) else f"{text}."


def _record_head(head: str, record: str, entries: Sequence[_Entry], spoken: _Vocab) -> str:
    """The sentence a parenthesised record hung off: a cited one, or one the transcript states, is
    this visit's; one the record states is the record's copy and goes; one a dated clinic record
    states (but the parenthesis does not) is that record's, without today's "Patient reports"."""
    if not re.search(r"\w", _ANY_BRACKET.sub(" ", head)):
        return ""
    if _SOURCE_LABEL.search(" ".join(_CITATION.findall(head))):
        return _closed(head)
    tokens = _restating_tokens(head)
    if not tokens or spoken.covers(tokens):
        return _closed(head)
    if _Vocab(_restating_tokens(record)).covers(tokens):
        return ""
    dates = sorted({e.date for e in _record_holders(head, entries) if e.date}, reverse=True)
    if not dates:
        return _closed(head)
    rest = _REPORT_LEAD.sub("", head.strip())
    return _closed(f"Earlier record ({dates[0]}): {_capitalised(rest)}")


def _unwrapped_records(body: str, entries: Sequence[_Entry], spoken: _Vocab) -> str:
    """Round 12 b, d — "Amlodipine 5 mg once daily for hypertension (Earlier record (2025-11-14):
    Known hypertension, currently on amlodipine 5 mg once daily.)" (e2e r12 e1): the record is its
    own sentence, so every later rule ("was on", one label per block, its home) reads it as the
    record; the sentence it hung off is kept, dropped or written as the record's (:func:`_record_head`).
    """
    if not _PAREN_RECORD.search(body):
        return body
    lines: list[str] = []
    for line in body.split("\n"):
        while m := _PAREN_RECORD.search(line):
            depth, end = 0, None
            for at in range(m.start(), len(line)):
                if line[at] == "(":
                    depth += 1
                elif line[at] == ")":
                    depth -= 1
                    if depth == 0:
                        end = at
                        break
            if end is None:
                break
            record = _closed(line[m.end() : end].strip())
            before = line[: m.start()]
            stops = list(_SENTENCE_SPLIT.finditer(before))
            start = stops[-1].end() if stops else 0
            after = _AFTER_PAREN.match(line, end + 1)
            assert after is not None  # the pattern matches the empty string
            head = before[start:].rstrip()
            if cites := after.group("cites").strip():
                head = f"{head} {cites}"
            tail = line[after.end() :].lstrip()
            pieces = [p for p in (_record_head(head, record, entries, spoken), record) if p]
            if tail:
                pieces.append(_capitalised(tail))
            line = before[:start] + " ".join(pieces)
        lines.append(line)
    return "\n".join(lines)


#: Round 12 e — words two statements of one fact differ in: the allergy / reaction wording, "known",
#: "takes" ("Allergies: Penicillin (rash)" = "Allergy: penicillin (rash), reaction: gives them a
#: rash"). A lexicon of the post-pass, not a setting.
_FACT_FILLER = frozenset(
    "allergy allergies allergic reaction reactions give gives gave cause causes causing caused "
    "known take takes taking took medication medications medicine medicines drug drugs".split()
)


def _fact_words(text: str) -> frozenset[str]:
    """What a statement states: its words and numbers, its label, citations and filler aside."""
    m = _RECORD_OR_ENCOUNTER_LEAD.match(text)
    rest = text[m.end() :] if m else _LIST_MARKER.sub("", text)
    return frozenset(_stem(token) for token in _restating_tokens(rest) if token not in _FACT_FILLER)


def _rank(text: str) -> int:
    """0 a statement of this visit, 1 an earlier encounter's, 2 an earlier record's."""
    m = _RECORD_OR_ENCOUNTER_LEAD.match(text)
    if m is None:
        return 0
    return 2 if m.group("label").lower().startswith("earlier record") else 1


def _cited(text: str) -> frozenset[str]:
    return frozenset(
        label.strip() for body in _CITATION.findall(text) for label in body.split(",") if label
    )


def _one_statement_per_fact(body: str) -> str:
    """Round 12 e — within a section one statement per fact (e2e r12 v1: the penicillin allergy as
    "Allergies: … [S5 E1]", "Earlier record (2025-11-14): Allergy: …" and "Encounter 1 (…):
    Allergy: … [S5 E1]"): the statement of this visit stays; an earlier encounter's copy citing the
    same lines goes, and an earlier record stating nothing else goes. A record is kept when nothing
    else states it; a statement of this visit is never dropped."""
    if not body.strip() or not re.search(r"earlier record|encounter \d", body, re.IGNORECASE):
        return body
    line_count = len(body.split("\n"))
    sentences = _sentences(body)
    order = sorted(range(len(sentences)), key=lambda at: (_rank(sentences[at].text), at))
    seen: dict[frozenset[str], list[frozenset[str]]] = {}
    dropped: set[int] = set()
    for at in order:
        text = sentences[at].text
        facts = _fact_words(text)
        if not facts:
            continue
        rank, cites = _rank(text), _cited(text)
        earlier = seen.get(facts, [])
        if rank == 2 and earlier or rank == 1 and any(cites <= kept for kept in earlier):
            dropped.add(at)
            continue
        seen.setdefault(facts, []).append(cites)
    if not dropped:
        return body
    kept = [s for at, s in enumerate(sentences) if at not in dropped]
    return _render(kept, line_count, emptied=_emptied(body, kept)) or _NOT_DISCUSSED


#: Round 12 e — the home of a clinic fact written in several sections, by kind, in order.
_FACT_HOMES = {
    "allergy": (r"\ballerg", r"\bmedications?\b|\bdrugs?\b", r"\btreatment\b"),
    "medication": (r"\bmedications?\b|\bdrugs?\b", r"\btreatment\b"),
    "condition": (r"\bpast\b|\bsurgical\b|\bmedical\b.*\bhistory\b", r"\bhistory\b"),
}


def _fact_kind(text: str) -> str:
    if _ALLERGY_TEXT.search(text):
        return "allergy"
    if _DOSE.search(_ANY_BRACKET.sub(" ", text).lower()):
        return "medication"
    return "condition"


def _clinic_records_in_home(plan: NotePlanV1, out: dict[str, str], keys: Sequence[str]) -> None:
    """Round 12 e — a clinic record written in several sections (e2e r12 e1: "Earlier record
    (2025-11-14): Amlodipine 5 mg once daily …" under Treatment History AND Medications &
    Allergies) is written in its home only: the template's medications section for a medicine,
    its allergies section for an allergy, the past history for a condition — else the first
    section that has it. A diagnosis section keeps a known diagnosis; the only statement of a
    record is never deleted."""
    found: dict[frozenset[str], list[tuple[str, str]]] = {}
    for key in keys:
        title = plan.heading_title(key)
        if _DIAGNOSIS_TITLE.search(title) or _DEMOGRAPHICS_TITLE.search(title):
            continue
        for sentence in _sentences(out.get(key, "")):
            if not EARLIER_RECORD_LEAD.match(sentence.text):
                continue
            if facts := _fact_words(sentence.text):
                found.setdefault(facts, []).append((key, sentence.text))
    drops: dict[str, set[str]] = {}
    for copies in found.values():
        holders = list(dict.fromkeys(key for key, _ in copies))
        if len(holders) < 2:
            continue
        kind = _fact_kind(" ".join(text for _, text in copies))
        home = _home(plan, holders, _FACT_HOMES[kind]) or holders[0]
        for key, text in copies:
            if key != home:
                drops.setdefault(key, set()).add(text)
    for key, texts in drops.items():
        body = out[key]
        line_count = len(body.split("\n"))
        kept = [s for s in _sentences(body) if s.text not in texts]
        out[key] = _render(kept, line_count, emptied=_emptied(body, kept)) or _NOT_DISCUSSED


def _earlier_encounter_readings_out_of_exam(
    plan: NotePlanV1,
    out: dict[str, str],
    keys: Sequence[str],
    times: Mapping[int, str | None],
    segment_encounters: Mapping[str, str],
    current_results: frozenset[str],
) -> None:
    """Round 13 (lane R input a) — "Encounter 1 (…): BP 150/95 mmHg [S8 E1]." above the open's
    "BP 142/90 mmHg, HR 78 bpm [R1]." in a revisit's Clinical Examination Updates (e2e r13 v3): an
    earlier encounter's reading — its "Encounter N" lead, or transcript citations of earlier
    encounters only — does not stand in this visit's examination when this visit measured the same
    vital (the open's results). It is not lost: the code-built Today box lists it under "Earlier
    today (Encounter N)". A finding that is not a reading stays.

    TASK-1079 r14 — this visit measured a vital also when its own (last) encounter's transcript
    states a reading of it: e2e r14 v1 kept encounter 1's "Pulse is 88 [S32 E1]" beside encounter
    2's spoken "pulse is 82 [S66 E2]" — that visit had no results rows at all. BP, pulse, RR, SpO2
    and temperature alike."""
    last = max(times, default=0)
    if last < 2:
        return
    today: set[str] = set()
    for block in plan.blocks:
        if block.role == "encounter_transcript" and block.key == f"encounter_{last}":
            today |= encounter_vitals(block.content)
    for block in plan.blocks:
        if block.role != "results" or block.label.lower().startswith("history"):
            continue
        for row in block.content.splitlines():
            if (m := re.match(r"^\s*\[(?P<label>R\d+)\]", row)) and m.group(
                "label"
            ) in current_results:
                today |= set(_dated_vital_readings(_normalise(_ANY_BRACKET.sub(" ", row))))
    if not today:
        return
    for key in keys:
        if not _current_exam(plan.heading_title(key)) or not out.get(key, "").strip():
            continue
        body = out[key]
        line_count = len(body.split("\n"))
        sentences = _sentences(body)
        kept: list[_Sentence] = []
        for sentence in sentences:
            text = sentence.text
            kinds = set(_dated_vital_readings(_normalise(_ANY_BRACKET.sub(" ", text))))
            lead = _RECORD_OR_ENCOUNTER_LEAD.match(text)
            seq = re.match(r"encounter\s+(\d+)", lead.group("label"), re.I) if lead else None
            cites = " ".join(_CITATION.findall(text))
            earlier = (
                int(seq.group(1)) < last
                if seq
                else bool(_TRANSCRIPT_LABEL.search(cites))
                and not (_cited_result_labels(text) & current_results)
                and bool(encounters := _cited_encounters(text, segment_encounters))
                and max(encounters) < last
            )
            if kinds and earlier and kinds <= today:
                continue
            kept.append(sentence)
        if len(kept) != len(sentences):
            out[key] = _render(kept, line_count, emptied=_emptied(body, kept)) or _NOT_DISCUSSED


_ALLERGY_TITLE = re.compile(r"\ballerg", re.IGNORECASE)


def _clinic_allergies_in_home(plan: NotePlanV1, out: dict[str, str], keys: Sequence[str]) -> None:
    """Round 13 #3 — "Earlier record (2025-11-14): Chief Complaints: occasional palpitations.
    Allergy: penicillin (rash)" under Past Medical & Surgical History (e2e r13 e1): a clinic
    allergy — a labelled record sentence, or an uncited one continuing a record's line — is written
    in the template's allergies section, with its record label, and once: the section stating the
    same fact already keeps it there. The rest of the record keeps its label. A template with no
    allergies section (the revisit's) is left alone."""
    home = next((k for k in keys if _ALLERGY_TITLE.search(plan.heading_title(k))), None)
    if home is None:
        return
    for key in keys:
        title = plan.heading_title(key)
        if key == home or _DEMOGRAPHICS_TITLE.search(title) or not out.get(key, "").strip():
            continue
        if not _ALLERGY_TEXT.search(out[key]) or "earlier record" not in out[key].lower():
            continue
        body = out[key]
        line_count = len(body.split("\n"))
        sentences = _sentences(body)
        kept: list[_Sentence] = []
        moved: list[str] = []
        line: int | None = None
        label = ""  # the record label the line's sentences carry, "" outside a record
        pending = False  # the labelled sentence moved; the next continuation takes the label
        for sentence in sentences:
            if sentence.line != line:
                line, label, pending = sentence.line, "", False
            m = _RECORD_OR_ENCOUNTER_LEAD.match(sentence.text)
            if m is not None:
                label = (
                    f"{m.group('label')}: "
                    if m.group("label").lower().startswith("earlier record")
                    else ""
                )
                pending = False
                labelled, continuing = bool(label), False
            else:
                continuing = bool(label) and not _CITATION.search(sentence.text)
                labelled = False
                if not continuing:
                    label, pending = "", False
            if (labelled or continuing) and _ALLERGY_TEXT.search(sentence.text):
                text = (
                    sentence.text.strip()
                    if labelled
                    else _with_lead(_LIST_MARKER.sub("", sentence.text).strip(), label)
                )
                moved.append(text)
                pending = pending or labelled
                continue
            if pending and continuing:
                sentence.text = _with_lead(_LIST_MARKER.sub("", sentence.text).strip(), label)
                pending = False
            kept.append(sentence)
        if not moved:
            continue
        out[key] = _render(kept, line_count, emptied=_emptied(body, kept)) or _NOT_DISCUSSED
        for text in moved:
            target = out.get(home, "")
            stated = {_fact_words(s.text) for s in _sentences(target)}
            if _fact_words(text) in stated:
                continue
            out[home] = (
                text
                if not target.strip() or _PLACEHOLDER_TEXT.match(target)
                else f"{target.rstrip()} {_closed(text)}"
            )


# --- TASK-1092 lane N2 (e2e round 17 rerun: X3, X6) ---------------------------------------------

#: X3 — a spoken change of a drug's dose: "I am increasing Metformin to 1000mg twice daily".
_SPOKEN_DOSE_CHANGE = re.compile(
    r"\b(?P<verb>increas|decreas|reduc|rais|lower|chang|switch)\w*\s+(?:the\s+)?(?:dose\s+of\s+)?"
    r"(?:(?:your|his|her|the)\s+)?(?P<drug>[a-z][a-z-]{2,})\s+(?P<prep>to|from|up|down)\b"
)
#: X3 — a spoken start of a drug at a dose: "I am starting amlodipine 5mg once daily".
_SPOKEN_START = re.compile(
    r"\b(?:start|initiat|begin|began|commenc|add)\w*\s+(?:(?:you|him|her|the patient)\s+on\s+|on\s+)?"
    r"(?P<drug>[a-z][a-z-]{2,})\s+(?P<dose>\d[\d,]*(?:\.\d+)?)"
)
#: TASK-1092 gfix — the dose a spoken change went TO: "… to 1000mg", "… from 500mg to 1000mg".
_DOSE_VALUE = r"(?P<dose>\d[\d,]*(?:\.\d+)?)"
_TARGET_AFTER_TO = re.compile(r"^\s*" + _DOSE_VALUE)
_TARGET_LATER_TO = re.compile(r"\bto\s+" + _DOSE_VALUE)
_FIRST_DOSE = re.compile(_DOSE_VALUE)
_CHANGE_WORD = {
    "increas": "increased",
    "rais": "increased",
    "decreas": "decreased",
    "reduc": "reduced",
    "lower": "reduced",
    "chang": "changed",
    "switch": "changed",
}
#: X3 — a sentence that continues a list of drugs: "Continue Aspirin 75mg …, Metformin …, and …".
_CONTINUE_LIST = re.compile(
    r"^(?P<head>\s*(?:[-*•–—]+\s*)?)(?:continue|continued|continuing)(?:\s+(?:with|on))?\s+"
    r"(?P<list>[^\[]+?)(?P<cites>(?:\s*\[[^\]]*\])*)\s*(?P<stop>[.;]?)\s*$",
    re.IGNORECASE,
)
_LIST_ITEM_SPLIT = re.compile(r"\s*,\s*(?:and\s+)?|\s+and\s+(?=[A-Za-z]+\s+\d)", re.IGNORECASE)


@dataclass(frozen=True)
class _TodayChange:
    """A drug the current encounter changed or started: how, and the line that said it."""

    word: str  # "increased", "reduced", "changed", "started"
    label: str  # stored form, ``S69 E2``
    dose: str | None = None  # the dose it went to / started at, canonical; None when not stated


def _dose_key(value: str) -> str:
    """A dose value in one spelling, a thousands comma ("1,000") read as a separator."""
    return canonical_number(re.sub(r"(?<=\d),(?=\d{3}\b)", "", value))


def _target_dose(prep: str, rest: str) -> str | None:
    """TASK-1092 gfix — the dose a spoken change went to: right after "to", else after a later "to"
    ("from 500mg to 1000mg", "up to 1000mg"); None when the line names none."""
    m = (_TARGET_AFTER_TO if prep == "to" else _TARGET_LATER_TO).search(rest)
    return _dose_key(m.group("dose")) if m else None


def _changed_or_started_today(
    plan: NotePlanV1, texts: Mapping[str, list[str]]
) -> dict[str, _TodayChange]:
    """X3 — per drug (lower-case), what the CURRENT encounter's own lines did to it: a dose change
    ("I am increasing Metformin to 1000mg") or a start at a dose ("I am starting amlodipine 5mg").
    A clinician's line, never a question; an earlier encounter's start is that visit's."""
    times, _ = _encounters(plan)
    last = max(times) if times else None
    clinician = _clinician_labels(plan)
    found: dict[str, _TodayChange] = {}
    for line in _spoken_lines(plan, texts):
        label = line.label.split()[0]
        if (last is not None and line.seq not in (None, last)) or (
            clinician and label not in clinician
        ):
            continue
        for sentence in re.split(r"(?<=[.!?])\s+", line.text):
            if sentence.rstrip().endswith("?"):
                continue
            for m in _SPOKEN_DOSE_CHANGE.finditer(sentence):
                dose = _target_dose(m.group("prep"), sentence[m.end() :])
                found.setdefault(
                    m.group("drug"), _TodayChange(_CHANGE_WORD[m.group("verb")], line.label, dose)
                )
            for m in _SPOKEN_START.finditer(sentence):
                found.setdefault(
                    m.group("drug"), _TodayChange("started", line.label, _dose_key(m.group("dose")))
                )
    return found


def _cite_with(cites: str, label: str) -> str:
    if not cites.strip():
        return f" [{label}]"
    return f" {_with_label(cites.strip(), label)}"


def _at_changed_dose(item: str, change: _TodayChange | None) -> bool:
    """TASK-1092 gfix — a "Continue" item is the change only at the dose the change went to."""
    if change is None or change.dose is None:
        return True
    named = _FIRST_DOSE.search(item)
    return named is None or _dose_key(named.group("dose")) == change.dose


def _continued_changes_reworded(body: str, today: Mapping[str, _TodayChange]) -> str:
    """X3 (e2e r17 rerun, section regenerate of Plan of Care – Current): "Continue Aspirin 75mg once
    daily after breakfast, Metformin 1000 milligrams twice daily with meals, Amlodipine 5mg once in the
    morning, and Atorvastatin 10 milligrams at night [S79 E2]." though this visit raised metformin and
    started amlodipine. In a "Continue <drug list>" sentence, a drug the current encounter changed or
    started is written as the change — "Metformin increased to 1000 milligrams …", "Amlodipine started
    at 5mg …", each also cited to the line that said it — and the drugs really continued keep
    "Continue". TASK-1092 gfix — only at the dose the change went to (or with no dose named): an item
    at another dose ("Continue amlodipine 5 mg" when the visit raised it to 10 mg) is left as written,
    never called "increased to 5 mg"."""
    if not today or not body.strip():
        return body
    sentences = _sentences(body)
    changed = False
    for sentence in sentences:
        m = _CONTINUE_LIST.match(sentence.text)
        if not m:
            continue
        items = [item.strip() for item in _LIST_ITEM_SPLIT.split(m.group("list")) if item.strip()]
        drug_of = [
            drug if _at_changed_dose(item, today.get(drug)) else ""
            for item, drug in zip(
                items,
                [re.sub(r"[^a-z-]", "", item.split()[0].lower()) for item in items],
                strict=True,
            )
        ]
        if not any(drug in today for drug in drug_of):
            continue
        cites = m.group("cites").strip()
        parts: list[str] = []
        kept: list[str] = []
        for item, drug in zip(items, drug_of, strict=True):
            change = today.get(drug)
            if change is None:
                kept.append(item)
                continue
            name, _, rest = item.partition(" ")
            rest = rest.strip()
            if change.word == "started":
                lead = (
                    f"{name} started at {rest}" if rest[:1].isdigit() else f"{name} started {rest}"
                )
            else:
                lead = f"{name} {change.word} to {rest}" if rest else f"{name} {change.word}"
            parts.append(f"{lead.rstrip()}{_cite_with(cites, change.label)}.")
        if kept:
            listed = kept[0] if len(kept) == 1 else f"{', '.join(kept[:-1])} and {kept[-1]}"
            parts.append(f"Continue {listed}{(' ' + cites) if cites else ''}.")
        sentence.text = m.group("head") + " ".join(parts)
        changed = True
    if not changed:
        return body
    return _render(sentences, len(body.split("\n")))


#: TASK-1092 w5a N-R19-5 — a sentence that says its medicines were started: "Started X …",
#: "X … started [S16 E1].", "X … was started".
_STARTED_LEAD = re.compile(
    r"^(?P<marker>\s*(?:[-*•–—]+\s*)?)(?:started|starting|start|initiated|commenced)\s+(?=\S)",
    re.IGNORECASE,
)
_STARTED_TAIL = re.compile(
    r"\s+(?:(?:was|were|has been|have been)\s+)?(?:started|initiated|commenced)"
    r"(?P<tail>(?:\s*\[[^\]]*\])*\s*[.!?]?\s*)$",
    re.IGNORECASE,
)
_START_WORD = re.compile(r"\b(?:start|initiat|begin|began|commenc|add(?:ing|ed)?\b)\w*")


def _started_in_consultation(drug: str, spoken_lines: Sequence[_SpokenLine]) -> bool:
    """A line of this consultation that starts ``drug`` (not a question)."""
    return any(
        contains(line.text, drug)
        and not line.text.rstrip().endswith("?")
        and _START_WORD.search(line.text) is not None
        for line in spoken_lines
    )


def _existing_medicines_not_started(body: str, spoken_lines: Sequence[_SpokenLine]) -> str:
    """TASK-1092 w5a N-R19-5 (e2e r19 rerun, encounter 1's Treatment History): "Metformin 500 mg BD
    for type 2 diabetes and Atorvastatin 10 mg at night started [S16 E1]." — S16 is the patient's
    answer to "What medicines are you taking at the moment?". A sentence saying its dosed medicines
    were started, citing transcript lines that name every one of them, when no line of this
    consultation starts any of them, says what the patient already takes: "Already taking …". A
    medicine a line starts ("I am also starting Aspirin 75mg …") keeps "started"; an earlier record's
    sentence is the record's wording."""
    if (
        not body.strip()
        or not spoken_lines
        or not re.search(r"\b(?:start|initiat|commenc)", body, re.I)
    ):
        return body
    by_label = {line.label: line for line in spoken_lines}
    line_count = len(body.split("\n"))
    sentences = _sentences(body)
    changed = False
    for sentence in sentences:
        if _RECORD_SENTENCE_LEAD.match(sentence.text):
            continue
        enc = _ENCOUNTER_SENTENCE_LEAD.match(sentence.text)
        lead = enc.group(0) if enc else ""
        rest = sentence.text[len(lead) :]
        head = _STARTED_LEAD.match(rest)
        tail = None if head else _STARTED_TAIL.search(rest)
        if head is None and tail is None:
            continue
        drugs = _dosed_drugs(_normalise(_CITATION.sub(" ", rest)))
        cited = [by_label[label] for label in _labels(rest) if label in by_label]
        if (
            not drugs
            or not cited
            or not all(any(contains(line.text, drug) for line in cited) for drug in drugs)
            or any(_started_in_consultation(drug, spoken_lines) for drug in drugs)
        ):
            continue
        if head is not None:
            body_text = rest[head.end() :]
            marker = head.group("marker")
        else:
            assert tail is not None
            body_text = rest[: tail.start()] + tail.group("tail").rstrip()
            marker = ""
        body_text = body_text.strip()
        if not body_text.endswith((".", "!", "?")):
            body_text += "."
        sentence.text = f"{lead}{marker}Already taking {body_text}"
        changed = True
    return _render(sentences, line_count) if changed else body


#: X6 — a condition claimed "ruled out" / "excluded", with the time / pending words that follow it.
_RULED_OUT = re.compile(
    r"\s*(?:,\s*)?(?:(?:has|have) been |(?:was|were|is|are) (?:now )?)?(?:ruled out|excluded)"
    r"(?:\s+(?:at (?:this|the) (?:time|stage|point|moment)|for now|currently|now|today))?"
    r"(?:\s*,?\s*pending\s+(?:the\s+|further\s+)?(?:tests?|investigations?|results?|work-?up))?",
    re.IGNORECASE,
)
#: X6 — a line that rules a condition out on a result: "No signs of a heart attack", "ruled out".
_RULES_OUT = re.compile(
    r"\b(?:ruled out|excluded|no signs? of|no evidence of|negative for)\b", re.IGNORECASE
)
#: X6 — a line that only doubts a condition, or defers it to tests: "I do not think you are having a
#: heart attack now, but we need tests", "we must rule out the heart first".
_DOUBT_PENDING_TESTS = re.compile(
    r"\b(?:do not|don't|dont) think\b|\bneed (?:some |more |further )?tests?\b|"
    r"\b(?:must|need to|have to|want to|will) rule out\b|\bto rule out\b",
    re.IGNORECASE,
)
_NOT_SUSPECTED = " not suspected at this time; tests ordered"
#: TASK-1092 w6a R20-1 — "must be / needs to be / to be ruled out": an intent to exclude a cause,
#: never a claim that it is excluded (e2e r20: "we must rule out the heart first" became "heart must
#: be not suspected at this time").
_INTENT_BEFORE = re.compile(
    r"\b(?:must|should|shall|will|needs?\s+to|has\s+to|have\s+to|yet\s+to|to)\s+be\s*$",
    re.IGNORECASE,
)
#: R20-1 — what the rewrite made of such an intent before it was told apart.
_INVERTED_INTENT = re.compile(
    r"(?P<intent>\b(?:must|should|shall|will|needs?\s+to|has\s+to|have\s+to|yet\s+to|to)\s+be)"
    r"\s+not suspected at this time(?P<tail>; tests ordered)",
    re.IGNORECASE,
)


def _ruled_out_as_not_suspected(body: str, texts: Mapping[str, list[str]]) -> str:
    """X6 (e2e r17 rerun, encounter 1 Diagnosis): "… heart attack ruled out at this time pending tests
    [S35 E1, S38 E1, S5 E1]." — the doctor said "I do not think you are having a heart attack now, but
    we need tests". A "ruled out" no cited line supports with a result, while a cited line only doubts
    it or orders the tests (or the claim itself says "pending"), is written "not suspected at this
    time; tests ordered". A result that rules it out ("No signs of a heart attack") keeps the claim.
    """
    # TASK-1092 w6a R20-1 — a stored inversion of an intent is the intent again.
    body = _INVERTED_INTENT.sub(r"\g<intent> ruled out\g<tail>", body)
    if not body.strip() or not _RULED_OUT.search(body):
        return body
    sentences = _sentences(body)
    changed = False
    for sentence in sentences:
        bare = _ANY_BRACKET.sub(" ", sentence.text)
        claim = _RULED_OUT.search(bare)
        if claim is None or _INTENT_BEFORE.search(bare[: claim.start()]):
            continue
        labels = [
            label for cites in _CITATION.findall(sentence.text) for label in _labels_in(cites)
        ]
        cited = [_strip_lead_label(row) for label in labels for row in texts.get(label, ())]
        if any(_RULES_OUT.search(line) for line in cited):
            continue
        pending = "pending" in claim.group(0).lower()
        if not pending and not any(_DOUBT_PENDING_TESTS.search(line) for line in cited):
            continue
        sentence.text = _RULED_OUT.sub(_NOT_SUSPECTED, sentence.text, count=1)
        changed = True
    if not changed:
        return body
    return _render(sentences, len(body.split("\n")))


# --- TASK-1094 R2: transcript dialogue pasted into a section -------------------------------------

#: What marks a sentence as speech rather than a clinical statement: a trailing-off ellipsis, a
#: "let them / let's", or an answer word it ends on ("… or climb. Yes"). A patient's own words in
#: the first person are not one — the post-pass writes those in the third person.
_SPEECH_MARK = re.compile(
    r"…|\.\.\.|\blet(?:'s| us| them| me)\b|[.!?…]\s*(?:yes|yeah|no|okay|ok)\s*[.!]?\s*$"
    # TASK-1094 R3-A — a dose as it was spoken, straight into its schedule with no unit
    # ("metformin one-thousand twice"): the note writes the dose ("three times daily" is fine).
    r"|\b(?:[a-z]+[- ])?(?:hundred|thousand)\s+(?:twice|once|thrice|times|a day)\b"
    # … what a companion says, as said ("their wife says mangoes are fine");
    r"|\b(?:wife|husband|son|daughter|mother|father|family|relative|sister|brother)\s+"
    r"(?:says|said|tells|told|thinks)\b"
    # … a turn opened on the doctor ("Yes, Dr. …"), and talk's own fillers.
    r"|^\s*(?:yes|yeah|no|okay|ok)\s*,?\s*(?:dr|doctor|sir|madam)\b|\b(?:you know|i mean)\b",
    re.IGNORECASE,
)
_BARE_ANSWER = re.compile(r"^\s*(?:yes|yeah|no|okay|ok|right)\s*[.!]?\s*$", re.IGNORECASE)
#: The share of a sentence's words a run of adjacent transcript lines must hold, and that run's
#: longest length: a paste spans a question and its answer ("Palpitations, or fainting… Only when
#: the patient walks fast or climb. Yes").
_PASTE_SHARE = 0.75
_PASTE_WINDOW = 3
_PASTE_MIN_WORDS = 4


def _pasted_dialogue_out(
    body: str, spoken: Sequence[_SpokenLine], flag: Callable[[str], None]
) -> str:
    """TASK-1094 R2 — a sentence that is transcript dialogue copied into a section (e2e: "Let them
    explain the medicines once more… metformin one-thousand twice" under the plan, "Palpitations,
    or fainting… Only when the patient walks fast or climb. Yes" under medications) is not note
    text: it carries a mark of speech (an ellipsis, the speaker's pronouns, a bare answer word) and
    a run of up to three adjacent transcript lines holds nearly every word of it. It is removed and
    the coverage says so; a clinical statement that merely cites the line stays."""
    if not body.strip() or not spoken:
        return body
    line_count = len(body.split("\n"))
    sentences = _sentences(body)
    kept: list[_Sentence] = []
    for sentence in sentences:
        bare = _ANY_BRACKET.sub(" ", _LIST_MARKER.sub("", sentence.text)).strip()
        words = [
            w
            for w in _tokens(_normalise(bare))
            if len(w) >= 3 and w not in _FILLER_WORDS and w not in _REPEAT_FILLER
        ]
        speech = _SPEECH_MARK.search(bare) or _BARE_ANSWER.match(bare)
        if not speech or len(words) < _PASTE_MIN_WORDS:
            kept.append(sentence)
            continue
        pasted = False
        for start in range(len(spoken)):
            window = spoken[start : start + _PASTE_WINDOW]
            vocab = _Vocab(t for line in window for t in _tokens(line.text))
            if sum(vocab.has(w) for w in words) >= _PASTE_SHARE * len(words):
                pasted = True
                break
        if not pasted:
            kept.append(sentence)
            continue
        flag(
            f'Removed "{bare.strip(" .")}": it repeats the conversation word for word instead of '
            "stating a clinical finding."
        )
    if len(kept) == len(sentences):
        return body
    return _render(kept, line_count) or _NOT_DISCUSSED


# --- TASK-1094 R3-A: courtesies, a drug bound to an unsupported dose, misfiled complaints -------

#: What is said to the patient, never what the note records: a turn fragment ("Yes, Dr.", "Dr."),
#: a courtesy ("Please sit down", "Have a seat"), a thank-you in any person ("Thank the patient,
#: Dr.", "The patient thanked the doctor").
_COURTESY = re.compile(
    r"^(?:(?:yes|yeah|okay|ok|no|right|sure)\s*,?\s*)?(?:dr|doctor|sir|madam|ma['’]?am)$"
    r"|^(?:please\s+)?(?:(?:sit|lie)\s+down|have a seat|take a seat|be seated|come in|relax|"
    r"wait (?:here|outside)|one (?:minute|moment|second))(?:\s+(?:here|please|now|there))?$"
    r"|^(?:the patient\s+)?thank(?:s|ed)?\b",
    re.IGNORECASE,
)
#: A greeting opening a sentence that goes on to say something ("Good morning, chest pain …").
_GREETING_LEAD = re.compile(
    r"^(?P<lead>\s*(?:[-*•–—]+\s*)?)(?:good\s+(?:morning|afternoon|evening)|hello|hi|namaste)"
    r"(?:\s*,?\s*(?:doctor|dr|sir|madam))?\s*[,!.]\s+(?=\S)",
    re.IGNORECASE,
)
#: An imperative said to the patient: "Please come back today with the results" is the advice
#: "Advised to come back today with the results".
_PLEASE = re.compile(r"^(?P<lead>\s*(?:[-*•–—]+\s*)?)please[,]?\s+(?P<verb>[a-z])", re.IGNORECASE)


def _courtesy_bare(text: str) -> str:
    return (
        re.sub(r"\s+", " ", _CITATION.sub(" ", _LIST_MARKER.sub("", text))).strip().strip(".,;:!? ")
    )


def _without_courtesies(body: str, flag: Callable[[str], None] | None = None) -> str:
    """TASK-1094 R3-A — greetings, thanks, "Please sit down" and turn fragments ("Yes, Dr.") are
    never note content (e2e r2: Plan "Please come back today with the results. Thank the patient,
    Dr. … Good Morning"): a courtesy sentence goes (and is flagged), a greeting before a statement
    goes, and an instruction said as "Please …" is written as the advice it records."""
    if not body.strip():
        return body
    line_count = len(body.split("\n"))
    sentences = _sentences(body)
    kept: list[_Sentence] = []
    for sentence in sentences:
        bare = _courtesy_bare(sentence.text)
        if bare and _COURTESY.match(bare):
            if flag is not None and len(bare.split()) > 1:
                flag(f'Removed "{bare}": it is conversation, not a clinical statement.')
            continue
        text = _GREETING_LEAD.sub(lambda m: m.group("lead"), sentence.text)
        text = _PLEASE.sub(lambda m: f"{m.group('lead')}Advised to {m.group('verb').lower()}", text)
        if text != sentence.text:
            sentence = _Sentence(text, sentence.separator, sentence.line)
        kept.append(sentence)
    if len(kept) == len(sentences) and all(
        a.text == b.text for a, b in zip(kept, sentences, strict=True)
    ):
        return body
    return _render(kept, line_count, emptied=_emptied(body, kept)) or _NOT_DISCUSSED


def _clinical_raw(raw: str) -> str:
    """A transcript line written back into the note, without what was only said to the patient
    ("Please come back today with the results. Thank you." → "Advised to come back today with the
    results")."""
    cleaned = _without_courtesies(raw)
    return "" if cleaned == _NOT_DISCUSSED else cleaned.rstrip(" .")


def _unsupported_doses_out(
    body: str, sources: DoseSources | None, flag: Callable[[str], None]
) -> str:
    """TASK-1094 R3-A (SAFETY) — a dose the note binds to a drug no source line binds it to
    ("Starting Metformin as in 75mg once daily": the ASR's "as in 75mg" was aspirin), or a dose
    bound to no drug, is removed with the part of its sentence that states it, and raised as a
    medication gap ("with a dose": safety-critical at sign-off). See :mod:`drug_dose_binding`."""
    if sources is None or not body.strip():
        return body
    line_count = len(body.split("\n"))
    sentences = _sentences(body)
    kept: list[_Sentence] = []
    changed = False
    for sentence in sentences:
        lead = _LIST_MARKER.match(sentence.text)
        prefix = lead.group(0) if lead else ""
        cited = _CITED_TAIL.match(sentence.text[len(prefix) :])
        if cited is None:
            kept.append(sentence)
            continue
        scoped = sources.with_note(sentence.text)
        parts, separators = split_dose_parts(cited.group("text"))
        keep, bad = kept_dose_parts(parts, scoped, separators)
        if not bad:
            kept.append(sentence)
            continue
        changed = True
        bare = _ANY_BRACKET.sub(" ", _LIST_MARKER.sub("", sentence.text))
        bare = re.sub(r"\s+", " ", bare).strip().strip(" .")
        for binding in dict.fromkeys(bad):
            flag(f'Removed "{bare}": {describe_binding(binding)}.')
        rest = "".join(
            f"{separators[index - 1] if at else ''}{parts[index]}" for at, index in enumerate(keep)
        ).strip()
        rest = re.sub(r"^(?:and|or|but|then)\s+", "", rest, flags=re.IGNORECASE).strip(" ,;")
        # TASK-1096 D3 — no fragment-only clause is left behind ("As it is safe with Metformin …");
        # a sentence left with no citation of its own by that is not written.
        clauses = [c for c in re.split(r"\s*;\s*", rest) if c.strip()]
        whole = [c for c in clauses if not is_fragment(c)]
        cites = cited.group("cites").strip()
        if len(whole) != len(clauses):
            if clauses and is_fragment(clauses[-1]):
                cites = ""
            if not (cites or any(_ANY_BRACKET.search(c) for c in whole)):
                continue
        rest = "; ".join(whole)
        if not re.search(r"[A-Za-z]{3,}", rest):
            continue
        text = f"{prefix}{rest[0].upper()}{rest[1:]}{' ' + cites if cites else ''}"
        kept.append(
            _Sentence(f"{text}{cited.group('tail') or '.'}", sentence.separator, sentence.line)
        )
    if not changed:
        return body
    return _render(kept, line_count, emptied=_emptied(body, kept)) or _NOT_DISCUSSED


def _states_a_test(text: str) -> bool:
    """A sentence of an investigations section that states a test: a test or result word, a
    reading, a value."""
    lead = _RECORD_OR_ENCOUNTER_LEAD.match(text)
    bare = _REPORTS_VERB.sub(" ", _ANY_BRACKET.sub(" ", text[lead.end() :] if lead else text))
    prose = _normalise(bare)
    # A number that is no duration ("for two weeks" is the complaint's) is a value.
    value = re.search(
        r"(?<![\d.])\d+(?:\.\d+)?(?![\d.])(?!\s*(?:minute|hour|day|week|month|year)s?\b)", prose
    )
    return bool(_RESULT_TEXT.search(bare) or _readings(prose) or value)


def _earlier_complaints_out_of_investigations(
    plan: NotePlanV1,
    out: dict[str, str],
    keys: Sequence[str],
    times: Mapping[int, str | None],
    flag_for: Callable[[str], Callable[[str], None]],
) -> None:
    """TASK-1094 R3-A — on a revisit, an earlier encounter's complaint copied under this visit's
    investigations (e2e r2: Investigations Compared carried visit 1's presenting complaints): a
    sentence there that names no test, result or reading and cites only an earlier encounter's
    lines is no investigation of this visit; it is removed and flagged."""
    last = max(times, default=0)
    if last < 2:
        return
    for key in keys:
        title = plan.heading_title(key)
        if not _INVESTIGATIONS_TITLE.search(title) or _PAST_TITLE.search(title):
            continue
        body = out.get(key, "")
        if not body.strip():
            continue
        sentences = _sentences(body)
        kept: list[_Sentence] = []
        for sentence in sentences:
            if EARLIER_RECORD_LEAD.match(sentence.text) or _states_a_test(sentence.text):
                kept.append(sentence)
                continue
            seqs = {
                int(m.group(1))
                for label in _labels(sentence.text)
                if _TRANSCRIPT_LABEL.search(label) and (m := re.search(r"\bE(\d+)$", label))
            }
            if not seqs or max(seqs) >= last:
                kept.append(sentence)
                continue
            bare = re.sub(r"\s+", " ", _ANY_BRACKET.sub(" ", sentence.text)).strip().strip(" .")
            flag_for(key)(
                f'Removed "{bare}": it is an earlier encounter\'s complaint, not an investigation '
                "of this visit."
            )
        if len(kept) != len(sentences):
            line_count = len(body.split("\n"))
            out[key] = _render(kept, line_count, emptied=_emptied(body, kept)) or _NOT_DISCUSSED


def postprocess_note(
    plan: NotePlanV1, sections: Mapping[str, str], keys: Sequence[str]
) -> PostPassResult:
    """``sections`` with the rules of the module docstring applied to ``keys``; the rest unchanged."""
    out = dict(sections)
    gaps: list[CoverageGap] = []
    titles = _block_titles(plan)
    entries = _history_entries(plan)
    texts, _ = _source_texts(plan)
    spoken_lines = _spoken_lines(plan, texts)
    clinician = _clinician_labels(plan)
    back_to_me = _clinician_back_to_me(plan)
    changes = _dose_changes(plan, texts)
    today = _changed_or_started_today(plan, texts)

    def _flagger(key: str) -> Callable[[str], None]:
        def _flag(detail: str) -> None:
            gaps.append(
                CoverageGap(
                    kind="ungrounded",
                    section_key=key,
                    # TASK-1094 D8 — the gap carries its section key; a client renders the title
                    # beside the detail, so a title prefix here read "Diagnosis: Diagnosis: …".
                    detail=detail,
                )
            )

        return _flag

    grams = _directive_grams(plan)
    times, interval = _encounters(plan)
    cut = cut_off_labels(plan)
    segment_encounters = _segment_encounters(plan)
    current_results = _current_result_labels(plan)
    current_readings = _current_readings_text(plan)
    spoken = _transcript_corpus(plan)
    spoken_vocab = _Vocab(spoken[1])
    history = _history_lines(plan)
    people = _source_name_words(plan)
    doses = dose_sources(plan)
    for key in keys:
        if key in out:
            # TASK-1094 B2 — a signatory or titled name no source states is not note text.
            text = _without_invented_people(out[key], people, _flagger(key))
            # TASK-1079 items 1, 3, 8 — a model's note on its draft out, a greeting out and a bare
            # label a citation, every clinic label "Earlier record".
            text = _without_greetings(_bracketed_bare_labels(_without_model_notes(text)))
            # TASK-1094 R3-A — a courtesy or a turn fragment is not note text either.
            text = _without_courtesies(text, _flagger(key))
            # TASK-1094 R2 — transcript dialogue pasted as a sentence is not note text.
            text = _pasted_dialogue_out(text, spoken_lines, _flagger(key))
            # TASK-1094 R3-A (SAFETY) — a dose bound to a drug no source binds it to goes.
            text = _unsupported_doses_out(text, doses, _flagger(key))
            # Round 9 D1 — a ledger row's "E1-F6 order:" out, a citation at its sentence's end.
            text = _without_ledger_prefixes(text)
            # Round 12 b, d — an earlier record in parentheses is its own sentence.
            text = _unwrapped_records(text, entries, spoken_vocab)
            text = _record_verb_label(_one_record_label(text), entries)
            # Round 13 #3 — a clinic sheet's "Chief Complaints:" field name is not note text.
            text = _without_record_field_names(text)
            # TASK-1092 w5a N-R19-2, F3 — what this consultation's lines state is no record's.
            text = _consultation_statements_not_records(text, spoken_lines, times)
            # Round 10 #2 — "Earlier record" only on what a dated clinic record states.
            text = _checked_record_labels(
                text,
                entries,
                spoken_lines,
                times,
                segment_encounters,
                current_results,
                _flagger(key),
                history,
                current_readings,
            )
            # TASK-1077 items 1, 2, 3, 5 — internal tags and LaTeX out, a copied directive out,
            # "(Encounter N)" as the citation it stands for, a cut-off line's number out.
            text = _without_heading_lead(text, plan.heading_title(key))
            # Round 12 a — a heading echo naming the encounter it reviews keeps the encounter lead.
            text = _without_heading_encounter_echo(text, plan.heading_title(key))
            # Round 10 #8 — and its heading echoed inside the body.
            text = _without_heading_echo(text, plan.heading_title(key))
            text = _without_entry_headers(text)
            text = _without_directive_echo(_without_internal_tags(text), grams)
            # TASK-1079 item 2 — the composed vitals row's lead, and "no vitals stated", out.
            text = _without_meta_rows(text)
            # Round 10 #8 — a remark about the transcript out, a narrated source as its statement.
            text = _without_source_narration(_without_meta_sentences(text), times)
            title = plan.heading_title(key)
            # Round 12 a — "Examination findings are not discussed." is "Not discussed".
            text = _without_topic_not_discussed(text, title)
            text = _cite_named_encounters(
                text,
                spoken_lines,
                times,
                complaints=bool(_ILLNESS_TITLE.search(title)) and not _PAST_TITLE.search(title),
                exam=bool(_EXAM_TITLE.search(title)) and not _PAST_TITLE.search(title),
            )
            if _FINDINGS_TITLE.search(plan.heading_title(key)):
                text = _label_uncited_earlier_readings(text, spoken_lines, times)
            # Round 12 a — the current encounter is the note's own: "in Encounter 2" goes.
            text = _without_current_encounter_mention(text, times)
            text = _without_cut_off_statements(text, cut, _flagger(key))
            # TASK-1075 items 5 + 3 — a block's title out, and a citation only where it supports;
            # TASK-1076 item 5 — third person, and a dose change says what it changed from.
            text = _without_block_titles(text, titles) if titles else text
            text = _third_person(text, clinician, back_to_me)
            text = _supported_citations(
                text,
                plan,
                entries,
                texts,
                spoken_lines,
                _flagger(key),
                inference=bool(_INFERENCE_TITLE.search(plan.heading_title(key))),
            )
            # TASK-1092 lane N2 X3 — "Continue" on a drug this visit changed or started is the change.
            text = _continued_changes_reworded(text, today)
            text = _superseded_dose_as_earlier(_with_dose_origin(text, changes), changes)
            # TASK-1092 lane N2 X6 — "ruled out" with only doubt or pending tests behind it.
            text = _ruled_out_as_not_suspected(text, texts)
            out[key] = collapse_repeats(text)
            out[key] = _without_empty_labels(out[key])
    keys_of = {key: {_key(s.text) for s in _sentences(text)} for key, text in out.items()}
    phrases = _short_history(plan)
    # TASK-1119 — a reading this visit's results state is this visit's, cited or not.
    said_today = (f"{spoken[0]}\n{current_readings}", spoken[1])
    results = _history_result_dates(plan)
    for key in keys:
        if key not in out:
            continue
        title = plan.heading_title(key)
        # TASK-1077 item 7 — an earlier record carries its date, in the one label form.
        out[key] = _dated_records(out[key], entries)
        # TASK-1079 item 8 — a clinic reading is the dated earlier record's, in every section.
        out[key] = _label_clinic_vitals(
            out[key],
            entries,
            said_today,
            led_only=bool(_PLAN_OR_ASSESSMENT_TITLE.search(title)),
            current=current_results,
        )
        if _DEMOGRAPHICS_TITLE.search(title):
            others = set().union(*(keys for other, keys in keys_of.items() if other != key))
            out[key] = _without_repeated_non_identity(out[key], others)
            continue
        if _INTERVAL_TITLE.search(title):
            out[key] = _state_interval(out[key], interval)
            continue
        if _PAST_TITLE.search(title):
            # TASK-1078 item 2 — past history copied from a clinic sheet carries that record's label
            # and date too (e2e r7: the allopurinol allergy, surgeries, thyroid histology).
            out[key] = _label_history(out[key], history, entries, spoken_vocab, spoken_lines)
            out[key] = _label_short_history(out[key], phrases, spoken_vocab)
            # Round 13 #2, #3 — the pre-summary's absence out, a short clinic fact dated.
            out[key] = _without_unheld_absences(out[key], entries, spoken_lines, _flagger(key))
            out[key] = _label_held_short_facts(out[key], entries, spoken_vocab, current_readings)
            continue
        if _EXAM_TITLE.search(title):
            out[key] = _split_earlier_results(out[key], results, spoken)
            out[key] = _label_earlier_exam(out[key], entries, said_today, current_results)
        # TASK-1076 item 1 — every section but a past-history one: an uncited sentence an earlier
        # record carries is that record's.
        out[key] = _label_history(out[key], history, entries, spoken_vocab, spoken_lines)
        out[key] = _label_short_history(out[key], phrases, spoken_vocab)
        # Round 13 #2, #3 — the pre-summary's absence out, a short clinic fact dated (a diagnosis
        # section's own statement is the diagnosis rule's).
        out[key] = _without_unheld_absences(out[key], entries, spoken_lines, _flagger(key))
        if not _DIAGNOSIS_TITLE.search(title):
            out[key] = _label_held_short_facts(out[key], entries, spoken_vocab, current_readings)
        if _DIAGNOSIS_TITLE.search(title):
            # Round 13 #4 — a known diagnosis is not merged with today's reading.
            out[key] = _known_diagnosis_apart(
                out[key], entries, spoken_lines, texts, spoken_rows(plan)
            )
            out[key] = _diagnosis_as_finding(out[key], texts)
        if _FINDINGS_TITLE.search(title):
            out[key] = _label_earlier_encounter(out[key], times, segment_encounters)
        # TASK-1092 lane NOTE N7 — an earlier encounter's statement cited to today's line is that
        # encounter's, re-cited.
        out[key] = _recited_earlier_encounter(out[key], spoken_lines, times)
        # TASK-1092 w4a N5 — and an uncited sentence of that encounter goes under its label.
        out[key] = _uncited_into_encounter_block(out[key], spoken_lines, times)
        out[key] = _without_unsupported_negatives(
            out[key], history, entries, spoken_vocab, _flagger(key)
        )
    # TASK-1077 item 6 — what sits under the wrong existing section moves to its own.
    _rehome(plan, out, [key for key in keys if key in out])
    # TASK-1079 item 9 — the current examination keeps this consultation's findings only.
    _earlier_out_of_exam(plan, out, [key for key in keys if key in out])
    # Round 11 d — what the patient reports is not an examination finding.
    _symptom_out_of_exam(plan, out, [key for key in keys if key in out], texts)
    # Round 9 D7 — the patient's complaint is not an investigation.
    _complaint_out_of_investigations(plan, out, [key for key in keys if key in out])
    # TASK-1094 R3-A — and an earlier encounter's complaint is not this visit's investigation.
    _earlier_complaints_out_of_investigations(
        plan, out, [key for key in keys if key in out], times, _flagger
    )
    # TASK-1078 item 6 — a copy out of its home's shadow. (Item 3, "today's story leads the
    # illness", is superseded by TASK-1079 owner decision 8: the illness never copies the complaint.)
    _without_copies(plan, out, [key for key in keys if key in out])
    # TASK-1079 items 5 + 6 — the illness does not repeat the complaint; plan and follow-up do not
    # carry the same sentence.
    _illness_without_complaint_copies(plan, out, [key for key in keys if key in out])
    # Round 10 #5 — the plan keeps today's orders before the follow-up dedupe reads it.
    _orders_into_plan(
        plan,
        out,
        [key for key in keys if key in out],
        max(times, default=0),
        segment_encounters,
        changes,
    )
    _plan_follow_up_once(plan, out, [key for key in keys if key in out])
    # Round 9 D8 — one reading, written once; round 10 #4 — in the examination, also when the
    # sentences differ.
    _one_reading_once(plan, out, [key for key in keys if key in out])
    _reading_written_once(
        plan, out, [key for key in keys if key in out], spoken[0], _measured_values(plan)
    )
    # Round 13 (lane R input a) — an earlier encounter's reading out of this visit's examination.
    _earlier_encounter_readings_out_of_exam(
        plan, out, [key for key in keys if key in out], times, segment_encounters, current_results
    )
    # Round 13 #3 — a clinic allergy is written in the template's allergies section.
    _clinic_allergies_in_home(plan, out, [key for key in keys if key in out])
    # Round 12 e — a clinic record written in several sections is written in its home only.
    _clinic_records_in_home(plan, out, [key for key in keys if key in out])
    # Round 15 #2 — a patient's quoted utterance and a copied question are not note text.
    _conversational_quotes_out(plan, out, [key for key in keys if key in out])
    # Round 17 F4 — and the doctor's answer word, with the transcript echo it opened.
    _answer_echoes_out(plan, out, [key for key in keys if key in out], texts)
    # TASK-1092 w3b F4 — the doctor's answer about drug safety is counselling, reworded or not.
    _safety_answers_to_counselling(plan, out, [key for key in keys if key in out], texts)
    # TASK-1092 lane NOTE X5 — the doctor's side-effect counselling is not a reported symptom.
    _counselling_out_of_symptoms(plan, out, [key for key in keys if key in out])
    # TASK-1092 w5a N-R19-8 — a line's orphaned fragment rejoins the sentence that cites the line.
    _orphan_fragments_joined(plan, out, [key for key in keys if key in out], spoken_lines)
    # TASK-1092 lane NOTE X2 — "no changes to the plan" is false when this visit changed a dose.
    if plan_changed_today(plan):
        for key in keys:
            if key in out:
                out[key] = _without_false_no_change_claims(out[key])
    for key in keys:
        if key in out:
            # TASK-1079 items 8, 7, 10, 11 — every record dated, its label once per block, one
            # "Not discussed", the clinic's misspellings corrected.
            # Round 12 e — one statement per fact within the section.
            text = _one_statement_per_fact(_dated_records(out[key], entries))
            # TASK-1092 w5a N-R19-3 — the merged block without ";:" and without a part twice.
            text = _one_part_per_statement(_record_label_once(text))
            # Round 9 D3 — an earlier record's medicine is not current.
            text = _record_not_current(text)
            # Round 17 F5, F13 — a reading set once, a dangling "and …" fragment joined.
            text = _without_dangling_fragments(_one_reading_set(text))
            out[key] = _corrected_misspellings(_one_not_discussed(text))
            # TASK-1092 w4a F3 — a medicine today's clinician line continues is today's.
            out[key] = _continued_today_unlabelled(out[key], spoken_lines, clinician, today)
            # TASK-1092 w5a N-R19-5 — a medicine the patient already takes was not "started".
            out[key] = _existing_medicines_not_started(out[key], spoken_lines)
            # TASK-1092 w5a N-R19-2 — and whatever step labelled it, never an earlier record.
            out[key] = _consultation_statements_not_records(out[key], spoken_lines, times)
            # TASK-1092 w5a N5 — today's lines never sit under an earlier encounter's label.
            out[key] = _todays_lines_out_of_encounter_block(out[key], spoken_lines, times)
    # TASK-1119 AC-7 — a drug an earlier record stopped is not stated as current.
    stopped_drugs_out(plan, out, keys, texts, gaps)
    # TASK-1121 — another person's illness is not this patient's history; a refused request no fact.
    third_party_out(plan, out, keys, gaps)
    # TASK-1122 AC-10, AC-11, AC-16 — a denied symptom, or an allergy no cited line holds, is not a finding.
    denied_findings_out(plan, out, keys, gaps)
    return PostPassResult(out, gaps)


def stopped_drugs_out(
    plan: NotePlanV1,
    sections: dict[str, str],
    keys: Sequence[str],
    texts: Mapping[str, Sequence[str]],
    gaps: list[CoverageGap],
) -> None:
    """``medication_status_guard`` on each sentence of ``keys``, in place: a part or a sentence it takes
    out raises a gap carrying its words."""
    if not plan.stopped_medications:
        return
    for key in keys:
        body = sections.get(key, "")
        if not body.strip():
            continue
        line_count = len(body.split("\n"))
        kept: list[_Sentence] = []
        changed = False
        for sentence in _sentences(body):
            reviewed = reviewed_sentence(
                sentence.text, plan.stopped_medications, plan.heading_title(key), texts
            )
            for detail in reviewed.details:
                gaps.append(CoverageGap(kind="ungrounded", section_key=key, detail=detail))
            changed = changed or reviewed.text != sentence.text
            if reviewed.text is not None:
                sentence.text = reviewed.text
                kept.append(sentence)
        if changed:
            sections[key] = (
                _render(kept, line_count, emptied=_emptied(body, kept)) or _NOT_DISCUSSED
            )


def postprocess_sections(
    plan: NotePlanV1, sections: Mapping[str, str], keys: Sequence[str]
) -> dict[str, str]:
    """:func:`postprocess_note`'s sections."""
    return postprocess_note(plan, sections, keys).sections


# Restoring what the ledger holds and the note does not (item 3) ----------------------------------

_EARLIER_LEAD = EARLIER_RECORD_LEAD
_TODAY_VITALS = re.compile(r"^Vitals stated in this consultation:\s*(?P<readings>.+)$")
_READING = re.compile(r"(?P<text>[^,\[]+?)\s*\[(?P<label>S\d+(?:\s+E\d+)?)\]")


def _current_only(text: str) -> str:
    """The section without its earlier-record sentences: what it states of this consultation.
    TASK-1079 item 7 — a record block the post-pass merged is one sentence (its parts joined with
    ";", L3); after a labelled sentence on its line only a sentence citing a record line alone is
    that record's too — an uncited one is this visit's, so a fact it states is not restored twice.
    """
    sentences = _sentences(text)
    kept: list[_Sentence] = []
    line: int | None = None
    in_record = False
    for sentence in sentences:
        if sentence.line != line:
            line, in_record = sentence.line, False
        if _EARLIER_LEAD.match(sentence.text):
            in_record = True
            continue
        cites = " ".join(_CITATION.findall(sentence.text))
        if in_record and _SOURCE_LABEL.search(cites) and not _TRANSCRIPT_LABEL.search(cites):
            continue
        in_record = False
        kept.append(sentence)
    return text if len(kept) == len(sentences) else _render(kept, len(text.split("\n")))


def _stored_run(
    labels: Iterable[str], texts: Mapping[str, list[str]], *, keep_last: bool = False
) -> str:
    stored = list(dict.fromkeys(_with_encounter(label, texts) for label in labels))
    if len(stored) > _MAX_STORED_CITATION_LABELS:
        # The stored-citation cap; a dose change's earlier line (last) is kept with the first two.
        cap = _MAX_STORED_CITATION_LABELS
        stored = [*stored[: cap - 1], stored[-1]] if keep_last else stored[:cap]
    return f"[{', '.join(stored)}]" if stored else ""


def _garbled_fact(
    plan: NotePlanV1,
    fact: CriticalFact,
    texts: Mapping[str, list[str]],
    home: str,
    gaps: list[CoverageGap] | None,
) -> bool:
    """Whether the ledger line is garbled (``key_changes.reads_as_garbled``), raised in ``gaps`` if so."""
    statement = (_ledger_statement(fact.fact_id, texts) or "").strip().rstrip(".")
    if not statement or not reads_as_garbled(plan, fact.kind, statement):
        return False
    if gaps is not None:
        labels = [_with_encounter(label, texts) for label in fact.citations if label in texts]
        gaps.append(
            CoverageGap(
                kind="missing_fact",
                fact_id=fact.fact_id,
                section_key=home,
                detail=garbled_fact_detail(fact.kind, statement, labels),
            )
        )
    return True


def _fact_sentence(
    fact: CriticalFact,
    texts: Mapping[str, list[str]],
    changes: Mapping[str, _DoseChange],
    clinician: Collection[str] = (),
) -> str | None:
    labels = [label for label in fact.citations if label in texts]
    statement = (_ledger_statement(fact.fact_id, texts) or "").strip().rstrip(".")
    if not statement:
        return None
    # TASK-1096 P1 (D4) — a ledger row the extractor took from raw speech ("Please cut down on …",
    # "tell us if it continues") is written as the clinical statement it records, or not at all.
    statement = _restorable(statement) or ""
    if not statement:
        return None
    # A statement every cited line of which the clinician said is the clinician's action.
    if _by_clinician(fact.citations, clinician):
        statement = _clinician_action(statement)
    if fact.kind == "dose_change":
        name = _substance_name(fact.key, statement, False)
        change = changes.get(name or "")
        new = re.search(r"\bto\s+(?P<new>.+)$", statement)
        if change is not None and new is not None:
            run = _stored_run([*labels, change.earlier_label.split()[0]], texts, keep_last=True)
            return (
                f"{change.drug.capitalize()} {change.verb} from {_dose_text(change.earlier)} to "
                f"{new.group('new')} {run}."
            )
        # "metformin to one thousand milligrams twice daily" — the ledger's verbless change.
        if bare := re.match(r"^(?P<drug>[A-Za-z][\w-]*)\s+to\s+(?P<rest>.+)$", statement):
            statement = f"{bare.group('drug')} changed to {bare.group('rest')}"
    sentence = _third_person_sentence(statement)
    return f"{sentence[0].upper()}{sentence[1:]} {_stored_run(labels, texts)}".rstrip() + "."


def _insert(body: str, sentence: str) -> str:
    if not body.strip() or _PLACEHOLDER_TEXT.match(body):
        return sentence
    return f"{body.rstrip()}\n{sentence}"


def _stated_in_note(out: Mapping[str, str], sentence: str) -> bool:
    """TASK-1079 r14 — a section of the note (its home first, read without its earlier-record
    sentences) already states every value and term of ``sentence``: writing it would say it twice
    (e2e r14 v1: "The patient's HbA1c is 9.2%. So the patient's diabetes is not well controlled
    [S53 E2]" under a section that said exactly that)."""
    tokens = _tokens(_normalise(_ANY_BRACKET.sub(" ", sentence)))
    if not tokens:
        return False
    for text in out.values():
        vocab = _Vocab(_tokens(_normalise(_ANY_BRACKET.sub(" ", _current_only(text)))))
        if all(vocab.has(token) for token in tokens):
            return True
    return False


def _restore_into(out: dict[str, str], home: str, sentence: str) -> bool:
    """``sentence`` written into ``home`` unless the note already states it; whether it was."""
    if _stated_in_note(out, sentence):
        return False
    out[home] = _insert(out[home], sentence)
    return True


# TASK-1096 P1 (D4, owner decision OD-1) — a restorer writes only a clinical statement. Speech is
# cleaned as the R3-A post-pass cleans it ("Please X" → "Advised to X", courtesies and turn
# fragments out); an acknowledgement ("Good.", "That is a relief.") goes; and speech that is still
# speech after that — a question, an answer to one, "tell us …" said to the patient — is not
# written into the note: it raises a coverage gap instead, so review sees what was not recorded.
_ACKNOWLEDGEMENT = re.compile(
    r"^(?:(?:very\s+)?good|great|fine|okay|ok|alright|all\s+right|right|correct|"
    r"exactly(?:\s+right)?|sure|yes|yeah|no|i\s+(?:see|understand)|"
    r"that(?:\s+is|['’]s)\s+(?:a\s+relief|good|fine|great)|thank(?:s|\s+you)\b.*|"
    r"welcome(?:\s+back)?)$",
    re.IGNORECASE,
)
_SPEECH_RESIDUE = re.compile(
    r"\?|\b(?:tell|call|ring|inform|update|message|text)\s+us\b"
    r"|\bas\s+(?:you|i|the\s+patient|the\s+doctor)\s+said\b|^(?:yes|yeah|no|okay|ok)\s*[,!]",
    re.IGNORECASE,
)
_SPOKEN_SENTENCE = re.compile(r"(?<=[.!?])\s+")


def _restorable(raw: str) -> str | None:
    """``raw`` speech as the clinical statement the note may write, or None when it is not one."""
    cleaned = _clinical_raw(_INTERJECTION.sub("", raw.strip()).rstrip(" ."))
    kept: list[str] = []
    for piece in _SPOKEN_SENTENCE.split(cleaned):
        text = piece.strip()
        bare = _INTERJECTION.sub("", text).strip().rstrip(" .!")
        if not bare or _ACKNOWLEDGEMENT.match(bare):
            continue
        if _SPEECH_RESIDUE.search(text):
            return None
        kept.append(bare)
    return ". ".join(kept) or None


def _spoken_raw(rows: Mapping[str, str], label: str) -> str:
    """The words of THIS plan's transcript line ``label`` ("S7" or "S7 E1") — never a same-day
    prequel or record sentence that cites a label of the same name (TASK-1096 P1, D1)."""
    return _strip_lead_label(rows.get(label.split()[0], "")).strip()


#: TASK-1096 P1 — a clinician's first-person action on a medicine or a test ("I am increasing
#: Metformin to …", "I am also referring you for …"), after any lead clause ("Because the sugars are
#: high, …"). Written as the action it records ("Metformin increased to …"), never as the
#: patient's ("The patient is increasing …").
_CLINICIAN_ACT = re.compile(
    r"^(?P<lead>(?:[^,.;]*,\s*)?)(?:i\s+am|i['’]m|i\s+will|i['’]ll|we\s+are|we['’]re|we\s+will|"
    r"we['’]ll)\s+(?:also\s+|just\s+|now\s+)?(?P<verb>[a-z]+)\s+(?P<rest>.+)$",
    re.IGNORECASE,
)
_ACTION_PAST = {
    **{
        verb: past
        for past, verbs in {
            "increased": ("increase", "increasing"),
            "reduced": ("reduce", "reducing", "decrease", "decreasing", "lower", "lowering"),
            "started": ("start", "starting"),
            "stopped": ("stop", "stopping"),
            "changed": ("change", "changing"),
            "continued": ("continue", "continuing"),
            "added": ("add", "adding"),
            "switched": ("switch", "switching"),
            "prescribed": ("prescribe", "prescribing"),
            "referred": ("refer", "referring"),
            "ordered": ("order", "ordering"),
            "sent": ("send", "sending"),
            "booked": ("book", "booking"),
            "arranged": ("arrange", "arranging"),
            "requested": ("request", "requesting"),
            "scheduled": ("schedule", "scheduling"),
        }.items()
        for verb in verbs
    }
}
#: The patient the action is done to: "starting you on …", "referring him for …".
_ACTION_PATIENT = re.compile(
    r"^(?:you|him|her|them|the\s+patient)(?:\s+(?:on|onto))?\s+", re.IGNORECASE
)
#: Where the object of the action ends: its new dose, schedule or purpose.
_ACTION_TAIL = re.compile(
    r"\s+(?=(?:to|from|by|for|at|on|with|once|twice|thrice|daily|every|until|because|and)\b|\d)",
    re.IGNORECASE,
)


def _clinician_action(statement: str) -> str:
    """Each sentence of ``statement`` that states the clinician's own action on a medicine or a
    test, written as that action; every other sentence as it is."""
    out: list[str] = []
    for sentence in _SPOKEN_SENTENCE.split(statement.strip()):
        m = _CLINICIAN_ACT.match(sentence)
        past = _ACTION_PAST.get(m.group("verb").lower()) if m else None
        if m is None or past is None:
            out.append(sentence)
            continue
        rest = _ACTION_PATIENT.sub("", m.group("rest").strip())
        parts = _ACTION_TAIL.split(rest, maxsplit=1)
        thing, tail = parts[0].strip(), (parts[1].strip() if len(parts) > 1 else "")
        if thing and tail[:1].isdigit():
            # A dose straight after the medicine: "Started amlodipine 5mg once daily".
            action = f"{past.capitalize()} {thing} {tail}"
        elif thing and not re.match(r"(?:to|for|from|at|on|with)\b", thing, re.IGNORECASE):
            action = f"{thing[0].upper()}{thing[1:]} {past}{f' {tail}' if tail else ''}"
        else:
            action = f"{past.capitalize()} {rest}".rstrip()
        lead = m.group("lead")
        out.append(
            f"{lead}{action[0].lower()}{action[1:]}"
            if lead and thing[:1].islower()
            else f"{lead}{action}"
        )
    return " ".join(out)


def _by_clinician(labels: Iterable[str], clinician: Collection[str]) -> bool:
    spoken = [label.split()[0] for label in labels if label[:1] in "SA"]
    return bool(spoken) and all(label in clinician for label in spoken)


def _unrestored(
    plan: NotePlanV1,
    gaps: list[CoverageGap] | None,
    home: str,
    labels: Sequence[str],
    raw: str,
    fact_id: str | None = None,
) -> None:
    """OD-1 — what a restorer would have written but cannot state clinically, as a gap."""
    if gaps is None or not raw.strip():
        return
    ids = [
        plan.coverage.source_ids[label.split()[0]].id
        for label in labels
        if label.split()[0] in plan.coverage.source_ids
    ]
    quoted = raw.strip() if len(raw) <= 200 else f"{raw[:197].rstrip()}…"
    gaps.append(
        CoverageGap(
            kind="missing_fact",
            fact_id=fact_id,
            section_key=home,
            segment_ids=ids or None,
            detail=(
                f'Not written into the note: "{quoted}" [{", ".join(labels)}] is conversation '
                "that cannot be stated as a clinical statement; check whether the note states it."
            ),
        )
    )


_TODAY_LINE = re.compile(
    r"^\s*(?P<id>E(?P<seq>\d+)-F\d+)\s+(?P<kind>allergy|medication|dose_change|vital):\s*"
    r"(?P<statement>[^\[]*?)\s*\[(?P<cites>[^\]]*)\]"
)


def _restore_today_lines(
    plan: NotePlanV1,
    out: dict[str, str],
    view: Mapping[str, str],
    wanted: Sequence[str],
    texts: Mapping[str, list[str]],
    restored: list[str],
    cut: Collection[str] = (),
    gaps: list[CoverageGap] | None = None,
) -> None:
    """A Today-block statement the ledger did not mark critical (e2e r5 L3 B: "Your ECG is normal
    and the troponin is 12", a ``vital`` line) the note does not state of this consultation is
    written into its home section too — a reading-less ``vital`` is a result."""
    critical = {fact.fact_id for fact in plan.coverage.critical_facts or ()}
    stated = _Vocab(
        _tokens(_normalise(_ANY_BRACKET.sub(" ", "\n".join(view.get(key, "") for key in out))))
    )
    for block in plan.blocks:
        if block.role != "encounter_ledger":
            continue
        for row in block.content.splitlines():
            if "(superseded" in row or not (m := _TODAY_LINE.match(row)):
                continue
            fact_id = m.group("id")
            if fact_id in critical or fact_id in restored:
                continue
            cites = _labels_in(m.group("cites"))
            if cut and cites and set(cites) <= set(cut):
                continue
            tokens = _tokens(_normalise(m.group("statement")))
            numbers = [t for t in tokens if _NUMBER.match(t)]
            words = [t for t in tokens if not _NUMBER.match(t) and _content_word(t)]
            # TASK-1092 w6a F4 — the clinician's acknowledgement of a medication ("Fine, at a
            # vastet in ten milligrams at night") restates the patient's line: with its numbers
            # stated, the note already states it (e2e r20: written back as a second drug line).
            if (
                _ANSWER_LEAD.match(m.group("statement"))
                and numbers
                and all(n in stated.words for n in numbers)
            ):
                continue
            if all(n in stated.words for n in numbers) and (
                not words or sum(stated.has(w) for w in words) * 2 >= len(words)
            ):
                continue
            kind = m.group("kind")
            if kind == "vital" and not _readings(_normalise(m.group("statement"))):
                kind = "result"
            fact = CriticalFact(
                fact_id=fact_id,
                encounter_seq=int(m.group("seq")),
                key=f"{kind}:{words[0] if words else 'fact'}",
                kind=kind,
                anchors=words[:1],
                citations=_labels_in(m.group("cites")),
            )
            home = _gap_section(plan, fact, list(wanted), {})
            if home is not None and _garbled_fact(plan, fact, texts, home, gaps):
                continue
            sentence = _fact_sentence(fact, texts, {}, _clinician_labels(plan))
            if home is not None and sentence is None:
                # TASK-1096 P1 (OD-1) — a statement that is still speech is raised, not written.
                _unrestored(plan, gaps, home, fact.citations, m.group("statement"), fact_id)
            if home is None or sentence is None:
                continue
            if _restore_into(out, home, sentence):
                restored.append(fact_id)


#: TASK-1077 item 5 — the follow-up the doctor states ("review in four weeks"), read off the
#: normalised transcript line ("review in 4 week").
_FOLLOW_UP = re.compile(
    r"\b(?:review|follow[- ]?up|come back|see (?:you|me|him|her)|return)\b[^.;?]*?\bin\s+"
    r"(?P<n>\d+(?:\.\d+)?)\s+(?P<unit>day|week|month|year)s?\b"
)
_INTERJECTION = re.compile(r"^(?:(?:yes|yeah|okay|ok|so|and|right|alright|then)\b[,.!]?\s+)+", re.I)


def _restore_follow_up(
    plan: NotePlanV1,
    out: dict[str, str],
    wanted: Sequence[str],
    texts: Mapping[str, list[str]],
    gaps: list[CoverageGap] | None = None,
) -> None:
    """The follow-up interval the current encounter's transcript states, when no section of the
    note states it (e2e r6 L3 B: "review in four weeks" said ten times, no ledger fact, absent from
    the plan), written into the follow-up section — else the plan — from its line, cited."""
    times, _ = _encounters(plan)
    last = max(times) if times else None
    lines = [
        line for line in _spoken_lines(plan, texts) if last is None or line.seq in (None, last)
    ]
    found = [(line, m) for line in lines if (m := _FOLLOW_UP.search(line.text))]
    if not found:
        return
    first, m = found[0]
    stated = re.compile(rf"\b{re.escape(m.group('n'))}\s+{m.group('unit')}s?\b")
    note = "\n".join(_normalise(_ANY_BRACKET.sub(" ", out[key])) for key in wanted)
    if stated.search(note):
        return
    home = _home(plan, wanted, (r"\bfollow", r"^plan\b", r"\bplan\b(?!.*\bprevious)"))
    if home is None:
        return
    spoken = _spoken_raw(spoken_rows(plan), first.label)
    raw = _restorable(spoken) or ""
    labels = list(
        dict.fromkeys(line.label for line, found_m in found if found_m.group(0) == m.group(0))
    )[:_MAX_STORED_CITATION_LABELS]
    if not raw:
        _unrestored(plan, gaps, home, labels, spoken)
        return
    sentence = _spoken_third_person(plan, raw, labels)
    _restore_into(out, home, f"{sentence[0].upper()}{sentence[1:]} [{', '.join(labels)}].")


#: TASK-1078 item 4 — a transcript line that states a test's RESULT (not an order of it).
_RESULT_STATED = re.compile(
    r"\b(?:normal|abnormal|negative|positive|raised|elevated|clear|unremarkable|shows?|showed|"
    r"came back)\b|\b(?:is|was|are|were)\s+\d",
    re.IGNORECASE,
)
#: A number outside the citation brackets ("Troponin 12 ng/L"): a stated value.
_NUMBER_IN_TEXT = re.compile(r"\d")


#: A sentence that goes on from a stated result with a finding: "No signs of a heart attack."
_FINDING_TAIL = re.compile(r"^(?:no|without)\s+(?:signs?|evidence|features?)\s+of\b", re.I)


def _result_statement(raw: str) -> str | None:
    """TASK-1096 P1 (D4) — the sentences of a spoken line that state a result ("Your ECG is normal.
    No signs of a heart attack."), as a clinical statement; never the talk around them ("It took
    some time at the lab but it is done. Good.") nor a question naming a test."""
    kept: list[str] = []
    after_result = False
    for piece in _SPOKEN_SENTENCE.split(raw.strip()):
        text = piece.strip()
        norm = _normalise(text)
        if not text.rstrip(" .") or text.endswith("?"):
            after_result = False
        elif _RESULT_TEXT.search(text) and (
            _RESULT_STATED.search(norm) or _NUMBER_IN_TEXT.search(norm)
        ):
            kept.append(text)
            after_result = True
        elif after_result and _FINDING_TAIL.match(text):
            kept.append(text)
        else:
            after_result = False
    return _restorable(" ".join(kept)) if kept else None


def _restore_spoken_results(
    plan: NotePlanV1,
    out: dict[str, str],
    wanted: Sequence[str],
    texts: Mapping[str, list[str]],
    gaps: list[CoverageGap] | None = None,
) -> None:
    """A result the current encounter's transcript states ("Your ECG is normal and the troponin is
    12", e2e r7 L3 B — no ledger fact, absent from the whole note) that no section states of this
    consultation is written into the template's results section from its line, cited — once,
    however many times the audio repeats it."""
    times, _ = _encounters(plan)
    last = max(times) if times else None
    home = _kind_home(plan, "result", wanted)
    if home is None:
        return
    current = "\n".join(_current_only(out[k]) for k in wanted)
    note = _Vocab(_tokens(_normalise(_ANY_BRACKET.sub(" ", current))))
    # TASK-1079 — a test is stated as a RESULT only by a sentence that names it and states an
    # outcome: "ECG and troponin ordered" under the plan names the test, never its result.
    bare = [_ANY_BRACKET.sub(" ", s.text) for s in _sentences(current)]
    resulted = [
        _Vocab(_tokens(_normalise(text)))
        for text in bare
        if _RESULT_STATED.search(text) or _NUMBER_IN_TEXT.search(text)
    ]
    found: dict[str, list[str]] = {}
    unrestored: dict[str, tuple[str, list[str]]] = {}
    rows = spoken_rows(plan)
    for line in _spoken_lines(plan, texts):
        if last is not None and line.seq not in (None, last):
            continue
        if not _RESULT_TEXT.search(line.text) or not _RESULT_STATED.search(line.text):
            continue
        tokens = _tokens(line.text)
        tests = [t.lower() for t in _RESULT_TEXT.findall(line.text)]
        numbers = [t for t in tokens if _NUMBER.match(t)]
        # TASK-1079 r14 — a test name is read as the note's words read it: "hba1c" is "hba", "1".
        if all(
            any(all(vocab.has(word) for word in _tokens(test) or [test]) for vocab in resulted)
            for test in tests
        ) and all(n in note.words for n in numbers):
            continue
        spoken = _spoken_raw(rows, line.label)
        raw = _result_statement(spoken)
        if raw:
            found.setdefault(_repeat_key(raw), [raw]).append(line.label)
        elif spoken:
            unrestored.setdefault(_repeat_key(spoken), (spoken, []))[1].append(line.label)
    for spoken, labels in unrestored.values():
        _unrestored(plan, gaps, home, list(dict.fromkeys(labels)), spoken)
    for raw, *labels in found.values():
        cited = list(dict.fromkeys(labels))[:_MAX_STORED_CITATION_LABELS]
        sentence = _spoken_third_person(plan, raw, cited)
        run = ", ".join(cited)
        _restore_into(out, home, f"{sentence[0].upper()}{sentence[1:]} [{run}].")


#: TASK-1078 item 6 — "come back with the results" (no interval): the plan's return instruction.
#: TASK-1079 — or with the tests named: "come back with the ECG and troponin".
_RETURN_OBJECT = rf"(?:\bresults?\b|{_RESULT_TEXT.pattern})"
_RETURN_WITH = re.compile(
    rf"\b(?:come back|return|bring|see (?:you|me))\b[^.;?]*?\bwith\b[^.;?]*?{_RETURN_OBJECT}",
    re.IGNORECASE,
)
_RETURN_STATED = re.compile(
    rf"\b(?:come back|comes back|return\w*|bring\w*|review\w*)\b[^.\n]*{_RETURN_OBJECT}",
    re.IGNORECASE,
)


#: Words of :data:`_RESULT_TEXT` that name no particular test ("come back with the reports").
_GENERIC_RESULT_WORDS = frozenset({"report", "reports", "lab", "labs", "scan", "scans"})


def _resulted_later(line: _SpokenLine, spoken: Sequence[_SpokenLine]) -> bool:
    """A later encounter's line states a result for every test ``line``'s return names — or, when
    it names none ("come back with the results / reports"), any result."""
    if line.seq is None:
        return False
    tests = {test.lower() for test in _RESULT_TEXT.findall(line.text)} - _GENERIC_RESULT_WORDS
    resulted: set[str] = set()
    for later in spoken:
        if later.seq is None or later.seq <= line.seq or not _RESULT_STATED.search(later.text):
            continue
        named = {test.lower() for test in _RESULT_TEXT.findall(later.text)}
        if named and not tests:
            return True
        resulted |= named
    return bool(tests) and tests <= resulted


def _restore_return_with_results(
    plan: NotePlanV1,
    out: dict[str, str],
    wanted: Sequence[str],
    texts: Mapping[str, list[str]],
    gaps: list[CoverageGap] | None = None,
) -> None:
    """This visit's "come back with the results" / "… with the ECG and troponin" (e2e r7 L3 A,
    absent from the plan) — said in any encounter of the visit (TASK-1079) — when no section states
    a return with them, is written into the plan from its line, cited.

    TASK-1079 decision 10 — an earlier encounter's return is skipped when a LATER encounter states
    a result for the same tests (for "the results", any result): the loop it opened was closed."""
    spoken = _spoken_lines(plan, texts)
    lines = [
        line
        for line in spoken
        if _RETURN_WITH.search(line.text) and not _resulted_later(line, spoken)
    ]
    if not lines:
        # Round 17 D14 — a return a later encounter resulted is stale, its safety net is not.
        _restore_safety_net(
            plan,
            out,
            wanted,
            texts,
            [line for line in spoken if _RETURN_WITH.search(line.text)],
            gaps,
        )
        return
    # TASK-1079 — read on what the note states of THIS visit: an earlier record's "review with
    # reports" (a 2025 clinic plan) never stands in for today's "come back with the results".
    if any(_RETURN_STATED.search(_ANY_BRACKET.sub(" ", _current_only(out[key]))) for key in wanted):
        return
    home = _home(plan, wanted, (r"^plan\b", r"\bplan\b(?!.*\bprevious)", r"\bfollow"))
    if home is None:
        return
    said = _spoken_raw(spoken_rows(plan), lines[0].label)
    raw = _restorable(said) or ""
    labels = list(dict.fromkeys(line.label for line in lines))[:_MAX_STORED_CITATION_LABELS]
    if not raw:
        _unrestored(plan, gaps, home, labels, said)
        return
    sentence = _spoken_third_person(plan, raw, labels)
    _restore_into(out, home, f"{sentence[0].upper()}{sentence[1:]} [{', '.join(labels)}].")


#: Round 17 D14 — an emergency safety net: "go to the emergency department if …", "go straight to
#: casualty".
_SAFETY_NET = re.compile(
    r"\b(?:emergency|casualty|a\s*&\s*e|ambulance|(?:call|dial)\s+(?:108|112|911|999))\b",
    re.IGNORECASE,
)
#: The clauses of a spoken sentence: ", and …", "; …".
_SPOKEN_CLAUSE = re.compile(r"\s*(?:;|,\s*(?:and|but|or)\b|\band\s+(?=go\b|come\b|call\b))\s*")


def _restore_safety_net(
    plan: NotePlanV1,
    out: dict[str, str],
    wanted: Sequence[str],
    texts: Mapping[str, list[str]],
    returns: Sequence[_SpokenLine],
    gaps: list[CoverageGap] | None = None,
) -> None:
    """Round 17 D14 (owner decision 2026-10-21) — "Please come back to me today with the results,
    and go to the emergency department if the pain comes at rest" [S51 E1]: once a later encounter
    resulted the tests the return is stale and is not restored (decision 10), but the safety net in
    the same line still holds. When no sentence of this visit states an emergency safety net, the
    clause is written on its own into the follow-up section (else the plan), cited to its line."""
    if any(_SAFETY_NET.search(_ANY_BRACKET.sub(" ", _current_only(out[key]))) for key in wanted):
        return
    home = _home(plan, wanted, (r"\bfollow", r"^plan\b", r"\bplan\b(?!.*\bprevious)"))
    if home is None:
        return
    rows = spoken_rows(plan)
    for line in returns:
        raw = _spoken_raw(rows, line.label)
        pieces = [
            clause
            for sentence in re.split(r"(?<=[.!?])\s+", raw)
            for clause in _SPOKEN_CLAUSE.split(sentence)
        ]
        net = next((piece for piece in pieces if _SAFETY_NET.search(piece)), None)
        if net is None or _RETURN_WITH.search(_normalise(net)):
            continue
        clinical = _restorable(net)
        if not clinical:
            _unrestored(plan, gaps, home, [line.label], net)
            continue
        net = clinical
        sentence = _spoken_third_person(plan, net, [line.label])
        _restore_into(out, home, f"{sentence[0].upper()}{sentence[1:]} [{line.label}].")
        return


#: Round 15 #3 — the doctor's own referral or order of a test, read off a normalised line ("i am
#: also referring you for a treadmill stress test next week …"): its object up to a time / purpose
#: word. Starting, changing or stopping a medicine is not one (the ledger's medication facts are).
_SPOKEN_ORDER = re.compile(
    r"\b(?:i am|i'm|i will|i'll|we are|we're|we will|we'll|let me|let us|let's)\s+"
    r"(?:also\s+|just\s+|now\s+)?(?:order(?:ing)?|refer(?:ring)?|send(?:ing)?|book(?:ing)?|"
    r"arrang(?:e|ing)|request(?:ing)?|schedul(?:e|ing))\b"
    r"(?:\s+(?:you|him|her|them|the patient))?(?:\s+(?:for|to))?\s+(?P<object>[^.;?!]+)"
)
_ORDER_OBJECT_END = re.compile(
    r"\b(?:next|tomorrow|today|tonight|now|this|later|soon|to check|to see|to rule|to look|"
    r"so that|because|and then)\b|,"
)
#: A sentence that states an order or a referral, in whatever form ("Referred for …", "ECG
#: ordered", "stress test referral arranged").
_ORDER_WORD = re.compile(
    r"\b(?:refer\w*|order\w*|book\w*|arrang\w*|schedul\w*|request\w*|send|sent|sending)\b",
    re.IGNORECASE,
)


def _restore_spoken_orders(
    plan: NotePlanV1,
    out: dict[str, str],
    wanted: Sequence[str],
    texts: Mapping[str, list[str]],
    gaps: list[CoverageGap] | None = None,
) -> None:
    """Round 15 #3 — the current encounter's spoken referral or test order ("I am also referring
    you for a treadmill stress test next week", e2e r15 revisit: in no version's plan; "until the
    stress test" in the education named the test, never the referral) that no section states — no
    sentence of this visit cites its line, and none states an order with half of its object's words
    — is written into the plan from its line, cited, like "come back with the results". The doctor's
    lines only; an earlier encounter's order was that visit's plan."""
    times, _ = _encounters(plan)
    last = max(times) if times else None
    patient = _patient_side_labels(plan)
    home = _home(plan, wanted, (r"^plan\b", r"\bplan\b(?!.*\bprevious)"))
    if home is None:
        return
    current = [_current_only(text) for text in out.values()]
    stated = [s.text for text in current for s in _sentences(text)]
    rows = spoken_rows(plan)
    for line in _spoken_lines(plan, texts):
        label = line.label.split()[0]
        if (last is not None and line.seq not in (None, last)) or label in patient:
            continue
        m = _SPOKEN_ORDER.search(line.text)
        if m is None:
            continue
        thing = _ORDER_OBJECT_END.split(m.group("object"))[0]
        words = [w for w in _tokens(thing) if not _NUMBER.match(w)]
        if not words:
            continue
        if any(_cites_line(s, label) for s in stated) or any(
            _ORDER_WORD.search(bare := _ANY_BRACKET.sub(" ", s))
            and 2 * sum(_Vocab(_tokens(_normalise(bare))).has(w) for w in words) >= len(words)
            for s in stated
        ):
            continue
        raw = _spoken_raw(rows, label)
        # The line's own sentence that orders it: "Good. I am ordering …" keeps only the order.
        own = next(
            (
                piece
                for piece in re.split(r"(?<=[.!?])\s+", raw)
                if _SPOKEN_ORDER.search(_normalise(piece))
            ),
            raw,
        )
        said = own
        own = _restorable(own) or ""
        if not own:
            _unrestored(plan, gaps, home, [line.label], said)
            continue
        sentence = _spoken_third_person(plan, own, [line.label])
        if _restore_into(out, home, f"{sentence[0].upper()}{sentence[1:]} [{line.label}]."):
            stated.append(own)


# --- TASK-1094 M3 (local e2e, 2026-10-22): a new prescription and the patient's denials ----------

_START_HOMES = (r"\bprescri", r"\btreatment\s+plan\b", r"^plan\b", r"\bplan\b(?!.*\bprevious)")
#: TASK-1094 R2 — a section that counsels the patient: naming a medicine there ("Advised to take
#: Aspirin after breakfast") states no prescription.
_EDUCATION_TITLE = re.compile(r"\beducation\b|\bcounsel|\bconsent\b", re.IGNORECASE)


def _cites_line(sentence: str, label: str) -> bool:
    """``sentence`` cites the transcript line ``label`` ("S7" or "S7 E1") among its labels.
    TASK-1094 R2 — the round-1 check fed ``_labels`` the citation BODIES (``_CITATION.findall``),
    which hold no brackets, so it never matched and the guard it served never held."""
    line = label.split()[0]
    return any(cited.split()[0] == line for cited in _labels(sentence))


def _start_clauses(own: str) -> str:
    """The clauses of a spoken start that state the medicine — a follow-up, return or safety net
    said in the same breath ("…, and review in 4 weeks") is the plan's own line, never restated
    with the drug (TASK-1094 R2: it duplicated the follow-up)."""
    clauses = [c for c in _SPOKEN_CLAUSE.split(own) if c.strip()]
    kept = [
        c
        for c in clauses
        if not _FOLLOW_UP.search(_normalise(c))
        and not _RETURN_WITH.search(c)
        and not _SAFETY_NET.search(c)
    ]
    return ", ".join(c.strip() for c in kept) if kept else own


def _restore_spoken_medication_starts(
    plan: NotePlanV1,
    out: dict[str, str],
    wanted: Sequence[str],
    texts: Mapping[str, list[str]],
    gaps: list[CoverageGap] | None = None,
) -> None:
    """TASK-1094 M3 — a medicine the current encounter's clinician started or changed at a dose
    ("I am starting you on aspirin 75 mg once daily", TASK-1093 new visit: in no section of the
    note, and no ledger fact to restore it from) is written into the plan from its line, cited.
    The lines are :func:`_changed_or_started_today`'s: a clinician's, never a question, never an
    earlier encounter's.

    TASK-1094 R2 — the start is stated only by a sentence OUTSIDE patient education that names the
    medicine WITH its dose (read without earlier-record sentences): round 1 skipped whenever any
    section named the drug, so "Advised to take Aspirin after breakfast" under Patient Education
    stood in for the prescription and the dose was lost."""
    home = _home(plan, wanted, _START_HOMES)
    if home is None:
        return
    rows = spoken_rows(plan)
    stated = [
        s.text
        for key, text in out.items()
        if not _EDUCATION_TITLE.search(plan.heading_title(key) if key in wanted else "")
        for s in _sentences(_current_only(text))
    ]
    for drug, change in _changed_or_started_today(plan, texts).items():
        if change.dose is None:
            continue
        if any(
            (vocab := _Vocab(_tokens(_normalise(_ANY_BRACKET.sub(" ", s))))).has(drug)
            and change.dose in vocab.words
            for s in stated
        ):
            continue
        raw = _spoken_raw(rows, change.label)
        own = next(
            (
                piece
                for piece in re.split(r"(?<=[.!?])\s+", raw)
                if re.search(rf"\b{re.escape(drug)}\b", _normalise(piece))
            ),
            None,
        )
        if own is None:
            continue
        said = _start_clauses(own.strip())
        own = _restorable(said) or ""
        # TASK-1122 — ASR speech that reads as garbled is raised (``key_changes``), not written.
        if not own or reads_as_garbled(plan, "dose_change", own):
            _unrestored(plan, gaps, home, [change.label], said)
            continue
        sentence = _spoken_third_person(plan, own, [change.label])
        if _restore_into(out, home, f"{sentence[0].upper()}{sentence[1:]} [{change.label}]."):
            stated.append(own)


#: A patient's denial on a normalised line: "no chest pain", "no, no breathlessness", "i do not
#: have any fever", "never smoked". Each negated thing runs to a clause end.
_DENIAL = re.compile(
    r"(?:^|[,.;!?]\s*|\band\s+)(?:no,?\s+)?(?:i\s+(?:do not|don't|have not|haven't|did not|"
    r"didn't)\s+(?:have|had|get|got|feel|felt|notice|noticed|experience)\s+(?:any\s+)?|"
    r"i\s+have\s+no\s+|no\s+)"
    r"(?P<thing>[a-z][a-z' -]{2,40}?)\s*(?=[,.;!?]|\band\b|\bor\b|$)"
)
#: Words a denial names that are no clinical finding ("no problem", "no thanks").
_NOT_A_FINDING = frozenset(
    "problem problems issue issues worries worry idea thanks thank doctor sir madam need change "
    "changes time one more other questions question".split()
)
#: TASK-1094 R2 — the complaint's own section first: the e2e's denials belonged with it.
_DENIAL_HOMES = (r"\breview of systems\b", r"\bpresenting\b", r"\billness\b", r"\bsubjective\b")
#: TASK-1094 R2 — a patient's answer that is a plain "no" ("No.", "No, only when I walk fast").
_NO_ANSWER = re.compile(
    # TASK-1094 R3-A — a vocative or a hesitation may open it ("Doctor, no.", "Um, no").
    r"^\s*(?:(?:doctor|dr|sir|madam|um+|uh+|er+|oh)\b[,.]?\s+)*"
    r"(?:no|nope|not really|not at all|never|none|nothing like that)\b(?![- ]?one)"
)
#: TASK-1094 R2 — what a clinician's yes/no question asks about, as the thing a "no" denies. A
#: lexicon of the post-pass: "does the pain come at rest or at night" → "pain at rest or at night";
#: "does it go to your arm" → "radiation to the arm"; "any sweating, palpitations, or fainting" →
#: "sweating, palpitations, or fainting".
_ASKED_WHEN = re.compile(
    r"^(?:and\s+|so\s+)?(?:does|did|do|is|was)\s+(?:it|the pain|this pain|that pain|the chest pain)"
    r"\s+(?:ever\s+)?(?:come|happen|occur|start|appear)\w*\s+(?:on\s+)?"
    r"(?P<when>(?:at|during|when|while|in|after)\b.+)$"
)
_ASKED_SPREAD = re.compile(
    r"^(?:and\s+|so\s+)?(?:does|did|do|is)\s+(?:it|the pain|this pain|that pain|the chest pain)\s+"
    r"(?:ever\s+)?(?:go|spread|radiat|move|travel|shoot)\w*\s+(?:to|into|down|up)\s+"
    r"(?:your|the|his|her|my)?\s*(?P<site>.+)$"
)
_ASKED_ANY = re.compile(
    r"^(?:and\s+|or\s+|so\s+)?(?:any|do you (?:have|get|feel)(?: any)?|have you (?:had|got|noticed|"
    r"been having)(?: any)?|did you (?:have|get|notice|feel)(?: any)?|are you (?:having|getting)"
    # TASK-1094 R3-A — "Is there any swelling in the legs", "Any history of …".
    r"(?: any)?|(?:is|are) there(?: any)?|any history of)\s+"
    r"(?P<thing>.+)$"
)
_NEGATION_WORD = re.compile(r"\b(?:no|not|denies|denied|deny|without|nor|negative|never)\b", re.I)


def _asked_things(question: str) -> list[str]:
    """The things a clinician's line asks about, each a phrase a "no" answer negates."""
    things: list[str] = []
    for piece in re.split(r"\?", question):
        piece = piece.strip(" ,.;")
        if not piece:
            continue
        # The question part of a line that also says something first ("Okay. Any fever").
        piece = re.split(r"(?<=[.!])\s+", piece)[-1].strip(" ,.;")
        if m := _ASKED_WHEN.match(piece):
            things.append(f"pain {m.group('when').strip()}")
        elif m := _ASKED_SPREAD.match(piece):
            things.append(f"radiation to the {m.group('site').strip()}")
        elif m := _ASKED_ANY.match(piece):
            things.append(m.group("thing").strip())
    return things


def _thing_words(thing: str) -> list[str]:
    return [w for w in _tokens(thing) if len(w) >= 3 and w not in _FILLER_WORDS]


def _denied_in_note(stated: Sequence[str], thing: str) -> bool:
    """A sentence of this visit NEGATES ``thing``: it carries a negation and every word of it. A word
    the note names elsewhere ("Palpitations, or fainting…" pasted under medications) is no denial.
    """
    words = _thing_words(thing)
    if not words:
        return True
    for sentence in stated:
        bare = _ANY_BRACKET.sub(" ", sentence)
        if not _NEGATION_WORD.search(bare):
            continue
        vocab = _Vocab(_tokens(_normalise(bare)))
        if all(vocab.has(w) for w in words):
            return True
    return False


def _restore_spoken_negatives(
    plan: NotePlanV1, out: dict[str, str], wanted: Sequence[str], texts: Mapping[str, list[str]]
) -> None:
    """TASK-1094 M3 — the pertinent negatives the patient states in the current encounter ("No
    chest pain, no breathlessness", TASK-1093 new visit: the denials were in no section) are written
    into the complaint's section (a review of systems first) from their line, cited, when no
    sentence of this visit denies the things denied.

    TASK-1094 R2 — a plain "No" that answers the clinician's question right before it denies what
    that question asked ("Does the pain come at rest or at night?" → "No, only when I walk fast" →
    "No pain at rest or at night", cited to both lines); a "No" to anything else still reads as
    nothing. A denial is stated only by a negated sentence naming it, never by its word appearing
    somewhere in the note."""
    times, _ = _encounters(plan)
    last = max(times) if times else None
    patient = _patient_side_labels(plan)
    clinician = _clinician_labels(plan)
    home = next(
        (
            key
            for pattern in _DENIAL_HOMES
            for key in wanted
            if re.search(pattern, plan.heading_title(key), re.IGNORECASE)
            and not _PAST_TITLE.search(plan.heading_title(key))
        ),
        None,
    )
    if home is None or not patient:
        return
    stated = [s.text for text in out.values() for s in _sentences(_current_only(text))]
    spoken = [
        line for line in _spoken_lines(plan, texts) if last is None or line.seq in (None, last)
    ]
    for index, line in enumerate(spoken):
        label = line.label.split()[0]
        if label not in patient:
            continue
        things: list[str] = []
        labels = [line.label]
        before = spoken[index - 1] if index > 0 else None
        if (
            before is not None
            and before.label.split()[0] in clinician
            # TASK-1094 R3-A — the ASR writes the question without its "?" ("Any sweating,
            # palpitations or fainting."): a line whose last sentence asks is a question.
            and ("?" in before.text or _asked_things(before.text))
            and _NO_ANSWER.match(line.text)
            and "yes" not in _tokens(line.text)
        ):
            asked = _asked_things(before.text)
            if asked:
                things.extend(asked)
                labels = [before.label, line.label]
        for m in _DENIAL.finditer(line.text):
            thing = m.group("thing").strip()
            words = [w for w in _tokens(thing) if _content_word(w)]
            if not words or any(w in _NOT_A_FINDING for w in words):
                continue
            things.append(thing)
        things = [
            thing
            for thing in dict.fromkeys(things)
            if not any(w in _NOT_A_FINDING for w in _thing_words(thing))
            and not _denied_in_note(stated, thing)
        ]
        if not things:
            continue
        sentence = _spoken_third_person(
            plan, "; ".join(f"no {thing}" for thing in things), [line.label]
        )
        run = ", ".join(labels)
        # TASK-1094 R3-A — written when no sentence DENIES it (checked above): a section that holds
        # its words un-negated ("worse at night, eases with rest") is no denial, so the looser
        # every-word check of other restores must not stand in for it.
        out[home] = _insert(out[home], f"{sentence[0].upper()}{sentence[1:]} [{run}].")
        stated.append(sentence)


def restore_missing_facts(
    plan: NotePlanV1,
    sections: Mapping[str, str],
    keys: Sequence[str],
    gaps: list[CoverageGap] | None = None,
) -> tuple[dict[str, str], list[str]]:
    """The note with each critical fact it still leaves out written into its home section from
    the ledger, cited — read on the note without its earlier-record sentences, so a clinic line
    that happens to name the fact does not stand in for it — and the reading the current
    encounter states written into an examination section that does not state it. Returns the
    sections and the restored fact ids."""
    out = dict(sections)
    wanted = [key for key in keys if key in out]
    if not wanted:
        return out, []
    texts, _ = _source_texts(plan)
    view = {key: _current_only(text) for key, text in out.items()}
    restored: list[str] = []
    # TASK-1077 item 5 — a fact read off a line Stop cut off is the fragment's, never restored.
    cut = cut_off_labels(plan)
    if plan.coverage.critical_facts:
        facts = {
            fact.fact_id: fact
            for fact in plan.coverage.critical_facts
            if not (cut and fact.citations and set(fact.citations) <= cut)
        }
        changes = _dose_changes(plan, texts)
        result = check_coverage(plan, view, {}, checked_keys=wanted)
        for gap in result.gaps:
            if gap.kind != "missing_fact" or gap.fact_id not in facts:
                continue
            if gap.section_key not in wanted or gap.fact_id in restored:
                continue
            # TASK-1122 — a ledger line ASR garbled is raised for the audio, never written as a dose.
            if _garbled_fact(plan, facts[gap.fact_id], texts, gap.section_key, gaps):
                continue
            sentence = _fact_sentence(facts[gap.fact_id], texts, changes, _clinician_labels(plan))
            if sentence is None:
                continue
            if _restore_into(out, gap.section_key, sentence):
                restored.append(gap.fact_id)
    # TASK-1096 P1 (OD-1) — what a restorer cannot state clinically is added to ``gaps``.
    _restore_today_lines(plan, out, view, wanted, texts, restored, cut, gaps)
    _restore_follow_up(plan, out, wanted, texts, gaps)
    # TASK-1078 items 4 + 6 — today's spoken result, and "come back with the results".
    _restore_spoken_results(plan, out, wanted, texts, gaps)
    _restore_return_with_results(plan, out, wanted, texts, gaps)
    # Round 15 #3 — and today's spoken referral / test order.
    _restore_spoken_orders(plan, out, wanted, texts, gaps)
    # TASK-1094 M3 — today's spoken prescription start, and the patient's pertinent negatives.
    _restore_spoken_medication_starts(plan, out, wanted, texts, gaps)
    _restore_spoken_negatives(plan, out, wanted, texts)
    times, _ = _encounters(plan)
    last = max(times) if times else None
    exam = next(
        (
            key
            for key in wanted
            if _EXAM_TITLE.search(plan.heading_title(key))
            and not _PAST_TITLE.search(plan.heading_title(key))
        ),
        None,
    )
    if exam is not None:
        readings: list[str] = []
        for block in plan.blocks:
            for row in block.content.splitlines():
                if not (m := _TODAY_VITALS.match(row.strip())):
                    continue
                for reading in _READING.finditer(m.group("readings")):
                    tag = re.search(r"E(\d+)$", reading.group("label"))
                    if last is not None and tag and int(tag.group(1)) != last:
                        continue
                    value = re.search(r"\d+(?:\.\d+)?(?:/\d+)?", reading.group("text"))
                    stated = _normalise(_ANY_BRACKET.sub(" ", _current_only(out[exam])))
                    if value and not _value_in(stated, value.group(0)):
                        readings.append(
                            f"{reading.group('text').strip()} [{reading.group('label')}]"
                        )
        lines = [f"{', '.join(readings)}."] if readings else []
        # Round 11 (lane K) — the vitals the clinic measured for THIS visit (the Today row citing
        # the current results, e2e r11 revisit: BP 142/90 · HR 78 [R1]) when the examination
        # states none of them: the 2B model dropped them on the revisit.
        stated = _normalise(_ANY_BRACKET.sub(" ", _current_only(out[exam])))
        for parts, label in _measured_vitals(plan, last):
            values = {value for part in parts for value in _reading_values(part)}
            if values and not any(_value_in(stated, value) for value in values):
                lines.append(f"{', '.join(parts)} [{label}].")
        if lines:
            # TASK-1079 item 2 — the readings, never the composed row's "Vitals stated in this
            # consultation:" lead.
            out[exam] = _insert(out[exam], " ".join(lines))
            # Round 11 b — the reading now has its home: written once (e2e r11 e1: "High blood
            # pressure (BP 150/95 mmHg) [S8 E1]" under Diagnosis beside the restored exam reading).
            _reading_written_once(
                plan, out, wanted, _transcript_corpus(plan)[0], _measured_values(plan)
            )
    # Round 15 #1, #2 — what was restored keeps the post-pass's rules: an earlier encounter's
    # reading never stands in this visit's examination (e2e r15: encounter 1's non-critical "your
    # pulse is 88" ledger row was written back after the post-pass took the model's copy out), and
    # a patient's quoted utterance (a "Yes! …" row the ledger filed as a medication) is no fact.
    _earlier_encounter_readings_out_of_exam(
        plan,
        out,
        wanted,
        times,
        _segment_encounters(plan),
        _current_result_labels(plan),
    )
    _conversational_quotes_out(plan, out, wanted)
    return out, restored


#: Round 11 (lane K) — the Today row of the vitals the clinic measured for the current visit:
#: "Vitals measured for the current visit (Encounter 2, <time>), sent by the clinic at its start:
#: BP 142/90 mmHg · HR 78 bpm [R1] — …".
_MEASURED_VITALS = re.compile(
    r"^Vitals measured for the current visit\b(?:\s*\((?P<when>[^)]*)\))?[^:\[]*:\s*"
    r"(?P<readings>[^\[]+?)\s*\[(?P<label>R\d+)\]"
)


def _measured_vitals(plan: NotePlanV1, last: int | None = None) -> list[tuple[list[str], str]]:
    """The current visit's clinic-measured readings (``["BP 142/90 mmHg", "HR 78 bpm"]``) and the
    current results label they cite; a row naming an earlier encounter is not this visit's."""
    current = _current_result_labels(plan)
    found: list[tuple[list[str], str]] = []
    for block in plan.blocks:
        if block.role != "encounter_ledger":
            continue
        for row in block.content.splitlines():
            if not (m := _MEASURED_VITALS.match(row.strip())) or m.group("label") not in current:
                continue
            seq = re.search(r"\bencounter\s+(\d+)", m.group("when") or "", re.IGNORECASE)
            if last is not None and seq and int(seq.group(1)) != last:
                continue
            parts = [part.strip() for part in re.split(r"\s*[·;]\s*", m.group("readings"))]
            parts = [part for part in parts if part]
            if parts:
                found.append((parts, m.group("label")))
    return found


def _measured_values(plan: NotePlanV1) -> frozenset[str]:
    return frozenset(
        value
        for parts, _ in _measured_vitals(plan)
        for part in parts
        for value in _reading_values(part)
    )


#: The gap kinds a recheck of the stored note settles: one the post-pass resolved is dropped.
_SETTLED_KINDS = frozenset({"missing_fact", "number_mismatch", "ungrounded"})


def settle_coverage(
    plan: NotePlanV1,
    coverage: CoverageResultV1,
    before: Mapping[str, str],
    after: Mapping[str, str],
    keys: Sequence[str],
    added: Sequence[CoverageGap] = (),
) -> CoverageResultV1:
    """The coverage, without the gaps the post-pass closed — a missing fact it restored, a number
    whose line it cited, an earlier reading it labelled: a gap the note had ``before`` the
    post-pass and no longer has ``after`` it. Every other gap stays as reported, and the post-pass's
    own flags are added."""
    # TASK-1119 AC-7 — the stopped-drug gaps are the stored note's, and never lost: a removal's own gap
    # stands even when no fact ledger lets the rest of the note be checked.
    texts, _ = _source_texts(plan)
    still = stopped_drug_gaps(plan, after, keys, texts)
    if coverage.status == "unchecked":
        stopped = [
            gap
            for gap in added
            if is_stopped_drug_gap(gap)
            or is_polarity_gap(gap)
            or is_key_change_gap(gap)
            or is_third_party_gap(gap)
            or is_implausible_vital_gap(gap)
        ]
        if not stopped and not still:
            return coverage
        kept = [gap for gap in coverage.gaps if not is_stopped_drug_gap(gap)]
        # The rest of the note went unchecked, but these gaps stand: the report asks for a review.
        return coverage.model_copy(update={"status": "gaps", "gaps": [*kept, *still, *stopped]})

    def _keys(sections: Mapping[str, str]) -> set[tuple[str, str | None, str | None]]:
        result = check_coverage(
            plan,
            sections,
            {key: cited_labels(sections[key]) for key in keys if key in sections},
            repair_passes=coverage.repair_passes,
            checked_keys=keys,
        )
        return {(g.kind, g.fact_id, g.section_key) for g in result.gaps if g.kind in _SETTLED_KINDS}

    closed = _keys(before) - _keys(after)
    # TASK-1079 r14 — a "repeated the repair instructions" gap reports text taken out of the note,
    # not a statement a recheck can find: another ungrounded gap of its section closing (same key)
    # dropped it (e2e r14 v1 Treatment History: the "(" residue and no gap saying why).
    gaps = [
        *(
            g
            for g in coverage.gaps
            if (is_directive_leak_gap(g) or (g.kind, g.fact_id, g.section_key) not in closed)
            and not is_stopped_drug_gap(g)
        ),
        *still,
        *added,
    ]
    restored = {fact_id for kind, fact_id, _ in closed if kind == "missing_fact"}
    missing = [fact_id for fact_id in coverage.critical_facts.missing if fact_id not in restored]
    facts = coverage.critical_facts.model_copy(
        update={"missing": missing, "present": coverage.critical_facts.total - len(missing)}
    )
    if gaps == list(coverage.gaps) and missing == coverage.critical_facts.missing:
        return coverage
    return coverage.model_copy(
        update={
            "status": "gaps" if gaps else "complete",
            "gaps": gaps,
            "critical_facts": facts,
        }
    )
