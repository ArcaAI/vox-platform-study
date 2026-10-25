"""Turn the plan's call answers into ONE note: split each answer by section, merge in template order.

Pure and deterministic. A call writes only the sections the plan gave it — a heading it was not
given is dropped, so two parallel groups can never overwrite each other. ``section_regen`` carries
every ``preserve`` section unchanged from the latest note version.
"""

from __future__ import annotations

import json
import re
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any

from harness.services.note_plan.models import NotePlanV1
from harness.services.note_plan.template_match import match_section, squash

#: The literal body of a template heading nothing was written under — the same marker the
#: governed finalizer is told never to paraphrase.
NOT_DISCUSSED_MARKER = "Not discussed"

_HEADING = re.compile(r"^\s{0,3}#{1,6}\s+(?P<title>.+?)\s*#*\s*$")
_FENCE = re.compile(r"^\s*```(?:json)?\s*(?P<body>.*?)\s*```\s*$", re.DOTALL)
_BULLET = re.compile(r"^\s*(?:[-*\u2022]\s+)")
#: The code-built block the gateway appends to every delivered note (never a template section).
_RECORDED_FACTS = squash("Today's Recorded Facts")


@dataclass
class ParsedAnswer:
    """One call's answer, restricted to the sections that call was given."""

    sections: dict[str, str] = field(default_factory=dict)
    sources: dict[str, list[str]] = field(default_factory=dict)
    redactions: list[dict[str, Any]] = field(default_factory=list)


def _norm_title(value: str) -> str:
    return re.sub(r"\s+", " ", value.replace("_", " ")).strip().strip(":").strip().lower()


def _title_index(plan: NotePlanV1) -> dict[str, str]:
    index: dict[str, str] = {}
    for heading in plan.headings:
        index.setdefault(_norm_title(heading.title), heading.key)
        index.setdefault(_norm_title(heading.key), heading.key)
    return index


def _labelled(label: str | None, body: str) -> str:
    if not label:
        return body
    if "\n" in body or _BULLET.match(body):
        return f"{label}:\n{body}"
    return f"{label}: {body}"


def split_sections(text: str, plan: NotePlanV1, section_keys: Sequence[str]) -> dict[str, str]:
    """``text`` split on Markdown headings into ``{sectionKey: body}`` for ``section_keys`` only.

    Text before the first heading belongs to the call's section when the call has exactly one;
    an answer with no recognised heading at all is the call's first section.

    TASK-1092 lane DT — text under a heading the TEMPLATE does not have is moved, never dropped
    (owner directive 2026-10-22): into the call's section it matches by name (unlabelled) or by
    meaning (labelled with the heading), else kept with the section before it, labelled
    (``template_match.match_section``). A heading of ANOTHER call's section is still not written
    by this call, and an echo of the code-built recorded-facts block is left out (the gateway
    rebuilds it).
    """
    allowed = list(section_keys)
    titles = _title_index(plan)
    pairs = [(heading.key, heading.title) for heading in plan.headings]
    blocks: dict[str, list[str]] = {}
    preamble: list[str] = []
    current: str | None = None
    label: str | None = None
    lines: list[str] = []
    skipping = False
    matched_any = False
    last_key: str | None = None

    def flush() -> None:
        if current is None:
            return
        body = "\n".join(lines).strip()
        if body and not (label and body == NOT_DISCUSSED_MARKER):
            blocks.setdefault(current, []).append(_labelled(label, body))
        elif not body and label:
            # The heading may itself be the content (`Encounter 1 (2026-10-22 07:20 UTC)`).
            blocks.setdefault(current, []).append(label)
        else:
            blocks.setdefault(current, [])

    for line in text.splitlines():
        heading = _HEADING.match(line)
        if heading:
            flush()
            lines = []
            title = heading.group("title")
            key = titles.get(_norm_title(title))
            match = match_section(title, pairs)
            if key is None and match is not None and match[1] == "exact":
                key = match[0]
            if key is not None:
                if key in allowed:
                    current, label, skipping, matched_any, last_key = key, None, False, True, key
                    blocks.setdefault(key, [])
                else:
                    current, label, skipping = None, None, True
                continue
            if squash(title).startswith(_RECORDED_FACTS):
                current, label, skipping = None, None, True
                continue
            how: str
            if match is not None and match[0] in allowed:
                target, how = match[0], match[1]
            else:
                target, how = (last_key or allowed[0]), "adjacent"
            current, skipping, matched_any = target, False, True
            label = None if how == "name" else title
            if how != "adjacent":
                last_key = target
            continue
        if current is not None:
            lines.append(line)
        elif not skipping:
            preamble.append(line)
    flush()

    sections = {
        key: "\n".join(part for part in parts if part).strip() for key, parts in blocks.items()
    }
    lead = "\n".join(preamble).strip()
    if lead and (len(allowed) == 1 or not matched_any):
        target = allowed[0]
        sections[target] = f"{lead}\n\n{sections[target]}".strip() if sections.get(target) else lead
    return {key: body for key, body in sections.items() if body}


def _strip_fence(content: str) -> str:
    fenced = _FENCE.match(content)
    return fenced.group("body") if fenced else content


def _refs_of(entry: Mapping[str, Any]) -> list[str]:
    # The fixture names the list `refs`; the seeded finalizer schema names it `ids`.
    raw = entry.get("refs", entry.get("ids"))
    return (
        [str(item) for item in raw if isinstance(item, str) and item]
        if isinstance(raw, list)
        else []
    )


def _section_body(value: Any) -> str:
    """A section value as note text: a string as-is, a list of strings as bullet lines."""
    if isinstance(value, str):
        return value.strip()
    if isinstance(value, list):
        items = (_BULLET.sub("", item).strip() for item in value if isinstance(item, str))
        return "\n".join(f"- {item}" for item in items if item)
    return ""


def _keyed_sections(
    data: Mapping[str, Any], plan: NotePlanV1, section_keys: Sequence[str]
) -> dict[str, str]:
    """``{sectionKey | heading title: body}`` (any case) restricted to the call's sections."""
    titles = _title_index(plan)
    sections: dict[str, str] = {}
    for name, value in data.items():
        key = titles.get(_norm_title(name))
        if key is None or key not in section_keys:
            continue
        body = _section_body(value)
        if body:
            sections[key] = body
    return sections


def _names_a_section(
    data: Mapping[str, Any], plan: NotePlanV1, section_keys: Sequence[str]
) -> bool:
    titles = _title_index(plan)
    return any(titles.get(_norm_title(name)) in section_keys for name in data)


def parse_answer(content: str, plan: NotePlanV1, section_keys: Sequence[str]) -> ParsedAnswer:
    """One call's answer, whatever shape the model chose.

    * the finalizer JSON ``{case_note, redactions, sources}`` — ``case_note`` is headed text;
    * a JSON object keyed by section key or heading title (the per-call response format), each
      value a string or a list of lines, beside optional ``redactions`` / ``sources``;
    * plain headed Markdown.

    A JSON object that names none of the call's sections is read as text.
    """
    data: Any = None
    stripped = _strip_fence(content) if isinstance(content, str) else content
    try:
        data = json.loads(stripped)
    except (TypeError, ValueError):
        data = None
        # A JSON answer cut off mid-object (the output budget ran out) is not a note: storing it
        # as section text would put a raw blob in the chart. Every section reads as absent, so
        # coverage reports the gaps and the repair pass regenerates them.
        if isinstance(stripped, str) and stripped.lstrip().startswith("{"):
            return ParsedAnswer(sections={})
    if not isinstance(data, dict):
        return ParsedAnswer(sections=split_sections(content, plan, section_keys))
    if isinstance(data.get("case_note"), str):
        answer = ParsedAnswer(sections=split_sections(data["case_note"], plan, section_keys))
    else:
        keyed = _keyed_sections(data, plan, section_keys)
        if not keyed and not _names_a_section(data, plan, section_keys):
            return ParsedAnswer(sections=split_sections(content, plan, section_keys))
        # An object keyed by the call's sections whose values are all empty wrote nothing: it is
        # never read as text (the raw JSON would become the first section's body).
        answer = ParsedAnswer(sections=keyed)
    redactions = data.get("redactions")
    if isinstance(redactions, list):
        answer.redactions = [item for item in redactions if isinstance(item, dict)]
    sources = data.get("sources")
    if isinstance(sources, list):
        for entry in sources:
            if not isinstance(entry, dict):
                continue
            key = entry.get("sectionKey")
            if isinstance(key, str) and key in section_keys:
                answer.sources.setdefault(key, []).extend(_refs_of(entry))
    return answer


def _dedupe(values: Iterable[str]) -> list[str]:
    return list(dict.fromkeys(values))


def merge_sections(
    plan: NotePlanV1, generated: Mapping[str, str], preserved: Mapping[str, str]
) -> str:
    """The note as headed Markdown in TEMPLATE order.

    A generated section wins; a ``preserve`` section is carried verbatim (its text is required —
    a regenerate that cannot carry the rest of the note fails closed rather than dropping it);
    anything else renders the not-discussed marker.
    """
    preserve_keys = set(plan.preserve.section_keys) if plan.preserve else set()
    missing = [key for key in preserve_keys if key not in preserved]
    if missing:
        raise ValueError(f"preserved section text missing for: {sorted(missing)}")
    parts: list[str] = []
    for heading in plan.headings:
        body = (generated.get(heading.key) or "").strip()
        if not body and heading.key in preserve_keys:
            body = preserved[heading.key].strip()
        parts.append(f"## {heading.title}\n{body or NOT_DISCUSSED_MARKER}")
    return "\n\n".join(parts)


def merge_sources(plan: NotePlanV1, sources: Mapping[str, Sequence[str]]) -> list[dict[str, Any]]:
    """``[{sectionKey, refs}]`` in template order, for sections that cite anything."""
    merged: list[dict[str, Any]] = []
    for heading in plan.headings:
        refs = _dedupe(sources.get(heading.key, ()))
        if refs:
            merged.append({"sectionKey": heading.key, "refs": refs})
    return merged
