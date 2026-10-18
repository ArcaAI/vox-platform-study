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
"""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass

from harness.services.note_plan.models import NotePlanV1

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


def postprocess_sections(
    plan: NotePlanV1, sections: Mapping[str, str], keys: Sequence[str]
) -> dict[str, str]:
    """``sections`` with the rules of the module docstring applied to ``keys``; the rest unchanged."""
    out = dict(sections)
    for key in keys:
        if key in out:
            out[key] = collapse_repeats(out[key])
    keys_of = {key: {_key(s.text) for s in _sentences(text)} for key, text in out.items()}
    history = _history_lines(plan)
    for key in keys:
        if key not in out:
            continue
        title = plan.heading_title(key)
        if _DEMOGRAPHICS_TITLE.search(title):
            others = set().union(*(keys for other, keys in keys_of.items() if other != key))
            out[key] = _without_repeated_non_identity(out[key], others)
        elif _CURRENT_TITLE.search(title) and not _HISTORY_TITLE.search(title):
            out[key] = _label_history(out[key], history)
    return out
