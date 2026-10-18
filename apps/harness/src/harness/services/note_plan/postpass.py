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
"""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass

from harness.services.note_plan.coverage import (
    _ANY_BRACKET,
    _dated_vital_readings,
    _dosed_drugs,
    _expand,
    _labels_in,
    _normalise,
    _source_texts,
    _strip_lead_label,
)
from harness.services.note_plan.models import NotePlanV1
from harness.services.note_plan.normalise import contains

_SENTENCE_SPLIT = re.compile(r"(?<=[.!?])(\s+)")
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


def _label_history(body: str, history: Sequence[_HistoryLine]) -> str:
    if not history or not body.strip():
        return body
    line_count = len(body.split("\n"))
    sentences = _sentences(body)
    changed = False
    for sentence in sentences:
        if _SOURCE_LABEL.search(
            " ".join(m.group("body") for m in _CITATION.finditer(sentence.text))
        ):
            continue
        if _ALREADY_HISTORY.search(sentence.text):
            continue
        line = _restated_history(sentence.text, history)
        if line is None:
            continue
        marker = _LIST_MARKER.match(sentence.text)
        lead = marker.group(0) if marker else ""
        rest = sentence.text[len(lead) :]
        sentence.text = f"{lead}Earlier record{f' ({line.date})' if line.date else ''}: {rest}"
        changed = True
    return _render(sentences, line_count) if changed else body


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


def _cited_drugs_only(
    body: str, plan: NotePlanV1, entries: Sequence[_Entry], texts: Mapping[str, list[str]]
) -> str:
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
            drugs = _dosed_drugs(_normalise(_ANY_BRACKET.sub(" ", text)))
            cited = [label for label in _expand(labels, plan, texts) if label in texts]
            support = _normalise(
                "\n".join(_strip_lead_label(row) for label in cited for row in texts[label])
            )
            missing = [drug for drug in drugs if not contains(support, drug)]
            if not drugs or len(missing) < len(drugs):
                current += text + run
                continue
            changed = True
            holders = [
                entry for entry in entries if all(contains(entry.text, drug) for drug in missing)
            ]
            if not holders:
                current += text.rstrip()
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


def postprocess_sections(
    plan: NotePlanV1, sections: Mapping[str, str], keys: Sequence[str]
) -> dict[str, str]:
    """``sections`` with the rules of the module docstring applied to ``keys``; the rest unchanged."""
    out = dict(sections)
    titles = _block_titles(plan)
    entries = _history_entries(plan)
    texts, _ = _source_texts(plan)
    for key in keys:
        if key in out:
            # TASK-1075 items 5 + 3 — a block's title out, and a citation only where it supports.
            text = _without_block_titles(out[key], titles) if titles else out[key]
            out[key] = collapse_repeats(_cited_drugs_only(text, plan, entries, texts))
    keys_of = {key: {_key(s.text) for s in _sentences(text)} for key, text in out.items()}
    history = _history_lines(plan)
    spoken = _transcript_corpus(plan)
    for key in keys:
        if key not in out:
            continue
        title = plan.heading_title(key)
        if _DEMOGRAPHICS_TITLE.search(title):
            others = set().union(*(keys for other, keys in keys_of.items() if other != key))
            out[key] = _without_repeated_non_identity(out[key], others)
        elif _CURRENT_TITLE.search(title) and not _HISTORY_TITLE.search(title):
            out[key] = _label_history(out[key], history)
            if _EXAM_TITLE.search(title):
                out[key] = _label_earlier_exam(out[key], entries, spoken)
    return out
