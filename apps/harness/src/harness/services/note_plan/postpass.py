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

:func:`restore_missing_facts` then writes a critical fact (or a Today-block statement) the note leaves
out into its home section from the ledger, and :func:`settle_coverage` drops the gaps that closed.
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
    superseded_facts,
)
from harness.services.note_plan.models import (
    CoverageGap,
    CoverageResultV1,
    CriticalFact,
    NotePlanV1,
)
from harness.services.note_plan.normalise import canonical_number, canonical_unit, contains

#: A sentence ends after ``.``/``!``/``?`` — never after a lone capital ("T. NEBICARD", TASK-1076).
_SENTENCE_SPLIT = re.compile(r"(?<=[.!?])(?<!\b[A-Z]\.)(\s+)")
_CITATION = re.compile(r"\[(?P<body>[^\]]*)\]")
_SOURCE_LABEL = re.compile(r"(?<![\w-])[SAR]\d+(?![\w-])")
_LIST_MARKER = re.compile(r"^\s*(?:[-*•–—]+|\d+[.)])\s+")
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
_LINE_DATE = re.compile(r"\b\d{4}-\d{2}-\d{2}\b|(?<![\d/])\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b")
#: The share of a sentence's content words a history line must carry for the sentence to restate it.
_HISTORY_COVERAGE = 0.75
_HISTORY_MIN_WORDS = 3


def _key(sentence: str) -> str:
    text = _CITATION.sub(" ", _LIST_MARKER.sub("", sentence)).lower()
    return re.sub(r"\s+", " ", text).strip().strip(".,;:!? ").strip()


def _labels(cites: str) -> list[str]:
    return [
        part.strip()
        for match in _CITATION.finditer(cites)
        for part in match.group("body").split(",")
        if part.strip()
    ]


def _with_labels(text: str, labels: Sequence[str], tail: str) -> str:
    merged = list(dict.fromkeys(labels))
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
        key = _key(match.group("text"))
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


def _render(sentences: Sequence[_Sentence], line_count: int) -> str:
    lines: list[list[_Sentence]] = [[] for _ in range(line_count)]
    for sentence in sentences:
        lines[sentence.line].append(sentence)
    rendered: list[str] = []
    for kept in lines:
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
        key = _key(sentence.text)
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
        for word in _WORD.findall(_CITATION.sub(" ", text).lower())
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
    return next((line for line in matches if line.date), matches[0])


def _label_history(
    body: str,
    history: Sequence[_HistoryLine],
    entries: Sequence[_Entry] = (),
    spoken: _Vocab | None = None,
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
        if _ALREADY_HISTORY.search(sentence.text) or _PLACEHOLDER_TEXT.match(sentence.text):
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
                continue
            date = holder.date
        marker = _LIST_MARKER.match(sentence.text)
        lead = marker.group(0) if marker else ""
        rest = sentence.text[len(lead) :]
        sentence.text = f"{lead}Earlier record{f' ({date})' if date else ''}: {rest}"
        changed = True
    return _render(sentences, line_count) if changed else body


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


def _earlier_exam_dates(
    sentence: str, entries: Sequence[_Entry], spoken: tuple[str, frozenset[str]]
) -> list[str | None] | None:
    """The dates of the earlier records the sentence restates, or ``None`` when it is not one."""
    text = _normalise(_ANY_BRACKET.sub(" ", sentence))
    matched: list[_Entry] = []
    for values in _dated_vital_readings(text).values():
        for value in values:
            if _value_in(spoken[0], value):
                continue
            holder = next((entry for entry in entries if _value_in(entry.text, value)), None)
            if holder is not None and holder not in matched:
                matched.append(holder)
    if not matched:
        tokens = _tokens(sentence)
        if len(tokens) < _HISTORY_MIN_WORDS or _covers(tokens, spoken[1]):
            return None
        holder = next((entry for entry in entries if _covers(tokens, entry.tokens)), None)
        if holder is None:
            return None
        matched.append(holder)
    return [entry.date for entry in matched]


def _label_earlier_exam(
    body: str, entries: Sequence[_Entry], spoken: tuple[str, frozenset[str]]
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


#: A run of citation brackets (``[S5] [S13]`` / ``[S5], [S13]``), each naming a source label.
_CITATION_RUN = re.compile(r"(?:\[[^\]]*\][\s,;]*)*\[[^\]]*\]")
#: Where a sentence ends inside a clause: not after a lone capital ("T. NEBICARD").
_CLAUSE_SENTENCE_END = re.compile(r"(?<=[a-z0-9)%\]])[.!?]\s+")
_CLAUSE_LEAD = re.compile(r"^[\s,;]*(?:and\s+)?", re.IGNORECASE)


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
      clinic record's when one earlier record carries it (``From the clinic record (<date>): …``,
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
                        f'"{_ANY_BRACKET.sub(" ", text).strip(" ,;.")}" cites '
                        f"{', '.join(labels)}, which do not state it; the citation was removed."
                    )
                continue
            ends = list(_CLAUSE_SENTENCE_END.finditer(text))
            keep, moved = (text[: ends[-1].start()], text[ends[-1].end() :]) if ends else ("", text)
            head = (current + keep).rstrip(" ,;")
            if head.strip():
                rendered_head = head if head.endswith((".", "!", "?")) else f"{head}."
                current = f"{rendered_head} "
            else:
                current = ""
            date = next((entry.date for entry in holders if entry.date), None)
            current += "From the clinic record" + (f" ({date})" if date else "") + ": "
            current += _CLAUSE_LEAD.sub("", moved).rstrip()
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
    if not holders:
        return None
    dated = sorted((entry for entry in holders if entry.date), key=lambda e: e.date or "")
    return dated[-1] if dated else holders[0]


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
    "mobitz".split()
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


def _convert_person(text: str, doctor: bool, starts: bool) -> str:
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
            if prev_core in _ROMAN_BEFORE:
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
            while nxt < len(words) and words[nxt].lower() in _ADVERBS:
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


def _third_person_sentence(sentence: str) -> str:
    prose = _CITATION.sub(" ", sentence)
    if not _PERSON_WORD.search(prose):
        return sentence
    doctor = bool(_SECOND_PERSON.search(prose))
    parts = re.split(r"(\[[^\]]*\])", sentence)
    return "".join(
        part if part.startswith("[") else _convert_person(part, doctor, index == 0)
        for index, part in enumerate(parts)
    )


def _third_person(body: str) -> str:
    """First person copied from the transcript, in the third person: a sentence with "you" is the
    doctor's ("I am sending you" → "The doctor is sending the patient"), any other the patient's
    ("when I climb the stairs" → "when the patient climbs the stairs")."""
    if not body.strip() or not _PERSON_WORD.search(body):
        return body
    line_count = len(body.split("\n"))
    sentences = _sentences(body)
    changed = False
    for sentence in sentences:
        converted = _third_person_sentence(sentence.text)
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
            dose = (canonical_number(m.group("value")), canonical_unit(m.group("unit")))
            if dose in entry.doses:
                continue
            same = [value for value, unit in entry.doses if unit == dose[1]]
            verb = "changed"
            if same:
                verb = "increased" if float(same[0]) > float(dose[0]) else "decreased"
            out[drug] = _DoseChange(drug, frozenset(entry.doses), dose, line.label, verb)
    return out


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
            if (
                change is None
                or _DOSE_CHANGE.search(clause)
                or _DOSE_KEPT.search(clause)
                or _EARLIER_DOSE.search(clause)
                or _value_in(clause, change.earlier[0])
            ):
                current += text + run
                continue
            changed = True
            body_text = text.rstrip()
            punct = re.search(r"[.;,!?]+$", body_text)
            stop = punct.group(0) if punct else ""
            body_text = body_text[: len(body_text) - len(stop)]
            origin = f" ({change.verb} from {_dose_text(change.earlier)})"
            if run:
                current += f"{body_text}{origin}{stop} {_with_label(run, change.earlier_label)}"
            else:
                current += f"{body_text}{origin} [{change.earlier_label}]{stop}"
                if text != text.rstrip():
                    current += text[len(text.rstrip()) :]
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
        flag(f'"{text.strip()}" is stated by no transcript line or earlier record; it was removed.')
    return body if len(kept) == len(sentences) else _render(kept, line_count)


@dataclass
class PostPassResult:
    sections: dict[str, str]
    #: ``ungrounded`` gaps for what the post-pass took out (a citation, an unstated negative).
    gaps: list[CoverageGap] = field(default_factory=list)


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
    changes = _dose_changes(plan, texts)

    def _flagger(key: str) -> Callable[[str], None]:
        def _flag(detail: str) -> None:
            gaps.append(
                CoverageGap(
                    kind="ungrounded",
                    section_key=key,
                    detail=f"{plan.heading_title(key)}: {detail}",
                )
            )

        return _flag

    for key in keys:
        if key in out:
            # TASK-1075 items 5 + 3 — a block's title out, and a citation only where it supports;
            # TASK-1076 item 5 — third person, and a dose change says what it changed from.
            text = _without_block_titles(out[key], titles) if titles else out[key]
            text = _third_person(text)
            text = _supported_citations(
                text,
                plan,
                entries,
                texts,
                spoken_lines,
                _flagger(key),
                inference=bool(_INFERENCE_TITLE.search(plan.heading_title(key))),
            )
            out[key] = collapse_repeats(_with_dose_origin(text, changes))
    keys_of = {key: {_key(s.text) for s in _sentences(text)} for key, text in out.items()}
    history = _history_lines(plan)
    spoken = _transcript_corpus(plan)
    spoken_vocab = _Vocab(spoken[1])
    times, interval = _encounters(plan)
    segment_encounters = _segment_encounters(plan)
    for key in keys:
        if key not in out:
            continue
        title = plan.heading_title(key)
        if _DEMOGRAPHICS_TITLE.search(title):
            others = set().union(*(keys for other, keys in keys_of.items() if other != key))
            out[key] = _without_repeated_non_identity(out[key], others)
            continue
        if _INTERVAL_TITLE.search(title):
            out[key] = _state_interval(out[key], interval)
            continue
        if _PAST_TITLE.search(title):
            continue
        if _EXAM_TITLE.search(title):
            out[key] = _label_earlier_exam(out[key], entries, spoken)
        # TASK-1076 item 1 — every section but a past-history one: an uncited sentence an earlier
        # record carries is that record's.
        out[key] = _label_history(out[key], history, entries, spoken_vocab)
        if _FINDINGS_TITLE.search(title):
            out[key] = _label_earlier_encounter(out[key], times, segment_encounters)
        out[key] = _without_unsupported_negatives(
            out[key], history, entries, spoken_vocab, _flagger(key)
        )
    return PostPassResult(out, gaps)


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
    """The section without its earlier-record sentences: what it states of this consultation."""
    sentences = _sentences(text)
    kept = [s for s in sentences if not _EARLIER_LEAD.match(s.text)]
    return text if len(kept) == len(sentences) else _render(kept, len(text.split("\n")))


def _stored_run(labels: Iterable[str], texts: Mapping[str, list[str]]) -> str:
    stored = list(dict.fromkeys(_with_encounter(label, texts) for label in labels))
    if len(stored) > _MAX_STORED_CITATION_LABELS:
        # The stored-citation cap; a dose change's earlier line (last) is kept with the first two.
        stored = [*stored[: _MAX_STORED_CITATION_LABELS - 1], stored[-1]]
    return f"[{', '.join(stored)}]" if stored else ""


def _fact_sentence(
    fact: CriticalFact, texts: Mapping[str, list[str]], changes: Mapping[str, _DoseChange]
) -> str | None:
    labels = [label for label in fact.citations if label in texts]
    statement = (_ledger_statement(fact.fact_id, texts) or "").strip().rstrip(".")
    if not statement:
        # A fact no ledger block renders (a plan, a follow-up): its first cited transcript line.
        statement = next(
            (
                _strip_lead_label(row).strip().rstrip(".")
                for label in labels
                for row in texts[label]
                if _LEAD_LABEL.match(row)
            ),
            "",
        )
    if not statement:
        return None
    if fact.kind == "dose_change":
        name = _substance_name(fact.key, statement, False)
        change = changes.get(name or "")
        new = re.search(r"\bto\s+(?P<new>.+)$", statement)
        if change is not None and new is not None:
            run = _stored_run([*labels, change.earlier_label.split()[0]], texts)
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
            tokens = _tokens(_normalise(m.group("statement")))
            numbers = [t for t in tokens if _NUMBER.match(t)]
            words = [t for t in tokens if not _NUMBER.match(t) and _content_word(t)]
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
            sentence = _fact_sentence(fact, texts, {})
            if home is None or sentence is None:
                continue
            out[home] = _insert(out[home], sentence)
            restored.append(fact_id)


def restore_missing_facts(
    plan: NotePlanV1, sections: Mapping[str, str], keys: Sequence[str]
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
    if plan.coverage.critical_facts:
        facts = {fact.fact_id: fact for fact in plan.coverage.critical_facts}
        changes = _dose_changes(plan, texts)
        result = check_coverage(plan, view, {}, checked_keys=wanted)
        for gap in result.gaps:
            if gap.kind != "missing_fact" or gap.fact_id not in facts:
                continue
            if gap.section_key not in wanted or gap.fact_id in restored:
                continue
            sentence = _fact_sentence(facts[gap.fact_id], texts, changes)
            if sentence is None:
                continue
            out[gap.section_key] = _insert(out[gap.section_key], sentence)
            restored.append(gap.fact_id)
    _restore_today_lines(plan, out, view, wanted, texts, restored)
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
        if readings:
            out[exam] = _insert(
                out[exam], f"Vitals stated in this consultation: {', '.join(readings)}."
            )
    return out, restored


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
    if coverage.status == "unchecked":
        return coverage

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
    gaps = [
        *(g for g in coverage.gaps if (g.kind, g.fact_id, g.section_key) not in closed),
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
