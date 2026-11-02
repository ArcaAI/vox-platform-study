"""TASK-1092 wave-6 lane A — the Document template's own content rules, enforced on the note.

The templates are owner-frozen and the note follows its department / visit-type template exactly
(lane DT: headings, order, "Not discussed" for a missing section). Round 20 showed the template's
CONTENT rules were not enforced: today-only sections carried "Encounter 1 (…)" blocks, the interval
named no date, and investigation values carried none. Each heading of a template states its rule on
its own ``SOURCE:`` line and in its guidance bullets; this module reads those rules from the template
text the note was written with (the plan call's system prompt — the harness-doc lane's
``plan.system``, the governed lane's composed agent system) and enforces the ones a deterministic
pass can enforce. Nothing is hard-coded per template: a heading whose template text is absent, or
that states none of these rules, is left as it is.

* ``SOURCE: today's transcript only`` (owner decision 2026-10-22) — the section carries only the
  current encounter's content: an earlier encounter's sentences (an "Encounter N (…):" block, or a
  sentence citing only earlier encounters' lines) go, a per-encounter lead on the current
  encounter's own sentence goes, and an earlier clinic record ("Earlier record (…):") moves, word for
  word, to the first heading whose SOURCE line permits the prior record (a history heading first). A
  section left with nothing reads "Not discussed".
* "State the interval only if the previous visit date is known, and name the date it runs from." —
  the stated interval names the encounter and time it runs from.
* "Every value carries its date." / "Every result carries its date." — a value of this consultation
  stated without a date carries the current encounter's date.

The rules the deterministic pass cannot enforce (what the clinician characterised, a trend arrow
only between two dated values, metadata-only sections — the plan carries no encounter metadata) are
left to the model's instruction and to review.
"""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass

from harness.services.note_plan.merge import NOT_DISCUSSED_MARKER
from harness.services.note_plan.models import CoverageGap, NotePlanV1
from harness.services.note_plan.postpass import (
    _encounters,
    _render,
    _Sentence,
    _sentences,
)

#: A template heading line: ``**Presenting Complaints & Updates**``.
_HEADING = re.compile(r"^\*\*(?P<title>[^*\n]+?)\*\*\s*$", re.MULTILINE)
#: A heading's SOURCE bullet.
_SOURCE = re.compile(r"^\s*-\s*SOURCE:\s*(?P<source>[^\n]+)$", re.MULTILINE)
_TODAY_ONLY = re.compile(r"^today['’]s transcript only\b", re.IGNORECASE)
_METADATA = re.compile(r"^encounter metadata\b", re.IGNORECASE)
_PRIOR_RECORD = re.compile(r"\bprior record\b", re.IGNORECASE)
_INTERVAL_DATE = re.compile(r"\bname the date it runs from\b", re.IGNORECASE)
_VALUE_DATE = re.compile(r"\bevery (?:value|result) carries its date\b", re.IGNORECASE)
_HISTORY_TITLE = re.compile(r"\bhistory\b", re.IGNORECASE)

#: A sentence's per-encounter lead: "Encounter 1 (2026-10-22 10:58 UTC): ".
_ENCOUNTER_LEAD = re.compile(
    r"^(?P<marker>\s*(?:[-*•–—]+\s*)?)Encounter\s+(?P<seq>\d+)\s*(?:\([^)]*\))?\s*:\s*",
    re.IGNORECASE,
)
_RECORD_LEAD = re.compile(r"^\s*(?:[-*•–—]+\s*)?Earlier\s+record\b", re.IGNORECASE)
_BRACKET = re.compile(r"\[[^\]]*\]")
_CITED_SEQ = re.compile(r"(?<![\w-])[SA]\d+\s+E(?P<seq>\d+)\b")
_DATE = re.compile(r"\b\d{4}-\d{2}-\d{2}\b")
_VALUE = re.compile(r"\d")
_TRAILING_CITES = re.compile(r"(?P<cites>(?:\s*\[[^\]]*\])+)\s*(?P<stop>[.!?]?)\s*$")


@dataclass(frozen=True)
class SectionRule:
    """What a heading's template text states about its content."""

    #: ``SOURCE: today's transcript only.``
    today_only: bool = False
    #: The SOURCE line lets the prior record supply content (dated).
    permits_record: bool = False
    #: "name the date it runs from" — the interval heading.
    names_interval_date: bool = False
    #: "Every value / result carries its date."
    dates_values: bool = False


def _canonical(title: str) -> str:
    return " ".join(title.replace("’", "'").split()).casefold()


def section_rules(plan: NotePlanV1, template: str | None) -> dict[str, SectionRule]:
    """Each plan heading's rule, read from the template text, else from the Document template's own
    instruction for the section (TASK-1119 OD-1: a shape-built template renders no ``**Title**``
    block); empty when there is neither."""
    blocks: dict[str, str] = {}
    found = list(_HEADING.finditer(template or ""))
    for at, m in enumerate(found):
        end = found[at + 1].start() if at + 1 < len(found) else len(template or "")
        blocks.setdefault(_canonical(m.group("title")), (template or "")[m.end() : end])
    rules: dict[str, SectionRule] = {}
    for heading in plan.headings:
        block = blocks.get(_canonical(heading.title), heading.instruction)
        if block is None:
            continue
        source_m = _SOURCE.search(block)
        source = source_m.group("source").strip() if source_m else ""
        today_only = bool(_TODAY_ONLY.match(source))
        rules[heading.key] = SectionRule(
            today_only=today_only,
            permits_record=(
                not today_only
                and not _METADATA.match(source)
                and bool(_PRIOR_RECORD.search(source))
            ),
            names_interval_date=bool(_INTERVAL_DATE.search(block)),
            dates_values=bool(_VALUE_DATE.search(block)),
        )
    return rules


def _unwritten(text: str) -> bool:
    return not text.strip() or text.strip().rstrip(".") == NOT_DISCUSSED_MARKER


def _cited_seqs(text: str) -> set[int]:
    return {
        int(m.group("seq"))
        for bracket in _BRACKET.findall(text)
        for m in _CITED_SEQ.finditer(bracket)
    }


def _today_only(body: str, current: int, move_records: bool) -> tuple[str, list[str]]:
    """``body`` with only the current encounter's content, and the earlier-record sentences it
    carried (to move; kept in place when the template has no heading to take them)."""
    if _unwritten(body):
        return body, []
    line_count = len(body.split("\n"))
    kept: list[_Sentence] = []
    records: list[str] = []
    in_block = False
    line = -1
    for sentence in _sentences(body):
        if sentence.line != line:
            line, in_block = sentence.line, False
        lead = _ENCOUNTER_LEAD.match(sentence.text)
        seqs = _cited_seqs(sentence.text)
        if lead is not None:
            if int(lead.group("seq")) < current:
                in_block = True
                continue
            in_block = False
            rest = sentence.text[lead.end() :]
            sentence.text = f"{lead.group('marker')}{rest[:1].upper()}{rest[1:]}"
        elif in_block:
            if current not in seqs:
                continue
            in_block = False
        elif seqs and current not in seqs:
            continue
        if move_records and _RECORD_LEAD.match(sentence.text) and current not in seqs:
            records.append(sentence.text.strip())
            continue
        kept.append(sentence)
    rendered = _render(kept, line_count, emptied=set(range(line_count)))
    return (rendered.strip() or NOT_DISCUSSED_MARKER), records


def _record_home(plan: NotePlanV1, rules: Mapping[str, SectionRule]) -> str | None:
    permitted = [h.key for h in plan.headings if rules.get(h.key, SectionRule()).permits_record]
    history = [key for key in permitted if _HISTORY_TITLE.search(plan.heading_title(key))]
    found = history or permitted
    return found[0] if found else None


def _with_interval_date(
    body: str, interval: tuple[str, int] | None, times: Mapping[int, str | None]
) -> str:
    if interval is None or _unwritten(body) or _DATE.search(body):
        return body
    duration, seq = interval
    when = times.get(seq)
    if not when or re.search(r"\bencounter\s+\d", body, re.IGNORECASE):
        return body
    at = body.find(duration)
    if at < 0:
        return body
    named = f"{duration} since Encounter {seq} ({when})"
    out = body[:at] + named + body[at + len(duration) :]
    return out if out.rstrip().endswith((".", "!", "?")) else f"{out.rstrip()}."


def _with_value_dates(body: str, date: str) -> str:
    if _unwritten(body):
        return body
    line_count = len(body.split("\n"))
    sentences = _sentences(body)
    changed = False
    for sentence in sentences:
        bare = _BRACKET.sub(" ", sentence.text)
        if (
            not _VALUE.search(bare)
            or _DATE.search(sentence.text)
            or _RECORD_LEAD.match(sentence.text)
            or _ENCOUNTER_LEAD.match(sentence.text)
        ):
            continue
        tail = _TRAILING_CITES.search(sentence.text)
        if tail is not None:
            core = sentence.text[: tail.start()]
            sentence.text = f"{core} ({date}){tail.group('cites')}{tail.group('stop')}"
        else:
            stop = re.search(r"[.!?]?\s*$", sentence.text)
            assert stop is not None  # noqa: S101 — the pattern always matches
            sentence.text = f"{sentence.text[: stop.start()]} ({date}){stop.group(0)}"
        changed = True
    return _render(sentences, line_count) if changed else body


def record_left_in_today_only_gaps(
    plan: NotePlanV1,
    sections: Mapping[str, str],
    keys: Sequence[str],
    template: str | None,
) -> list[CoverageGap]:
    """TASK-1119 AC-10 — an earlier record a today-only section still holds, because no heading of the
    template takes one: it stays labelled, word for word, and the reviewer is told."""
    rules = section_rules(plan, template)
    gaps: list[CoverageGap] = []
    for key in keys:
        if not rules.get(key, SectionRule()).today_only or _unwritten(sections.get(key, "")):
            continue
        for sentence in _sentences(sections[key]):
            if _RECORD_LEAD.match(sentence.text):
                gaps.append(
                    CoverageGap(
                        kind="ungrounded",
                        section_key=key,
                        detail=(
                            f"{plan.heading_title(key)} is for this visit only, but holds an earlier "
                            f'record no heading takes: "{sentence.text.strip()}"'
                        ),
                    )
                )
    return gaps


def enforce_template_rules(
    plan: NotePlanV1,
    sections: Mapping[str, str],
    keys: Sequence[str],
    template: str | None,
    *,
    content: bool = True,
    dates: bool = True,
) -> dict[str, str]:
    """``sections`` with the template's content rules applied to ``keys``; the rest unchanged.
    ``content``: the today-only and interval rules; ``dates``: investigation values dated."""
    out = dict(sections)
    rules = section_rules(plan, template)
    if not rules:
        return out
    times, interval = _encounters(plan)
    current = max(times) if times else None
    wanted = [key for key in keys if key in out and key in rules]
    if content and current is not None:
        home = _record_home(plan, rules)
        moved: list[str] = []
        for key in wanted:
            if not rules[key].today_only:
                continue
            out[key], records = _today_only(
                out[key], current, home is not None and home in keys and home != key
            )
            moved.extend(text for text in records if text not in moved)
        if moved and home is not None and home in keys and home in out:
            body = out[home]
            new = [text for text in moved if text not in body]
            if new:
                lead = " ".join(new)
                out[home] = lead if _unwritten(body) else f"{body.rstrip()} {lead}"
    if content:
        for key in wanted:
            if rules[key].names_interval_date:
                out[key] = _with_interval_date(out[key], interval, times)
    when = times.get(current) if current is not None else None
    if dates and when and (date := _DATE.search(when)):
        for key in wanted:
            if rules[key].dates_values:
                out[key] = _with_value_dates(out[key], date.group(0))
    return out
