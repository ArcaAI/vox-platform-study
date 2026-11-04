"""TASK-1119 — a drug an earlier dated record stopped is not stated as current. Pure; no model call.

The register (``NotePlanV1.stopped_medications``) is read off the dated earlier records by the gateway
(``medication-status.ts``) and arrives with the plan; a restart today's transcript states has already
taken a drug off it. This module reads a note sentence against one entry:

* :func:`stated_as_current` — the sentence states the drug as current, continued or planned. Not a
  statement of the stop, a refusal, a question, an adverse event, another route, or a lab ("iron
  studies"). In a history section a bare dose is no such claim: a verb has to say so.
* :func:`reviewed_sentence` — what the post-pass does with a sentence: the drug's part goes (the rest of
  a list stays), and the removed words are in the gap, so nothing vanishes. It stays, with a non-removing
  gap from :func:`stopped_drug_gaps`, when the record only planned the stop, or when a cited transcript
  line of this consultation says the patient takes it. A record label does not save a sentence, unless it
  sits in a history section and is dated on or before the stop: that is what the record said then.

The words below are the grammar of a note sentence, like the post-pass's own; there is no drug lexicon.
"""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass

from harness.services.note_plan.models import CoverageGap, NotePlanV1, StoppedMedication

_BRACKET = re.compile(r"\[[^\]]*\]")
#: No sentence ends after a dosage form's abbreviation: "Inj. iron 200 mg given", "Tab. Metformin".
NOT_AFTER_FORM = (
    r"(?<!\b(?i:tab)\.)(?<!\b(?i:tabs)\.)(?<!\b(?i:cap)\.)(?<!\b(?i:caps)\.)(?<!\b(?i:inj)\.)"
    r"(?<!\b(?i:syp)\.)"
)
#: No sentence ends after a person's title: "advised by Dr. Prema", "Mrs. Menon".
NOT_AFTER_TITLE = (
    r"(?<!\bMr\.)(?<!\bMs\.)(?<!\bDr\.)(?<!\bMrs\.)(?<!\bSmt\.)(?<!\bMiss\.)"
    r"(?<!\bShri\.)(?<!\bProf\.)"
)
_RECORD_LEAD = re.compile(
    r"^\s*(?:[-*•–—]+\s*)?earlier record(?:\s*\((?P<date>[^)]*)\))?\s*:\s*", re.IGNORECASE
)
_ISO_DAY = re.compile(r"^\d{4}-\d{2}-\d{2}$")
#: A section about the past. A verb has to claim a drug is current there.
_HISTORY_TITLE = re.compile(r"\b(?:history|past|previous|prior)\b", re.IGNORECASE)
#: What stands before a drug in its part of the sentence and says it is not current.
_NOT_CURRENT_BEFORE = re.compile(
    r"\b(?:not|no|never|without|avoid|avoids|avoiding|avoided|off|stop|stops|stopped|stopping|"
    r"discontinue|discontinued|withdrawn|withdraw|held|hold|contraindicated|intoleran\w*|allerg\w*|"
    r"instead of|rather than|history of|h/o|(?<!continue )(?<!continuing )previous|previously|formerly|earlier|prior|past|had been|"
    r"was on|"
    r"were on|took|taken|used to|failed|tried|if|whether|can|could|should|might|may|would|consider\w*|"
    r"reconsider\w*|thought|asks?|asked|wants?|wanted|when|since|after|because|due to|from|by)\b"
    r"|n't\b",
    re.IGNORECASE,
)
#: What follows a drug in its part of the sentence and says the same.
_NOT_CURRENT_AFTER = re.compile(
    r"\b(?:stopped|stopping|discontinued|withdrawn|ceased|held|off|was|were|had|caused|causes|gave|"
    r"led|taken|earlier|previously|formerly|intoleran\w*|allerg\w*|reaction|side effects?|in the past)\b",
    re.IGNORECASE,
)
#: The list part right after a drug's, stating its stop: "on glimepiride, later stopped in July".
_STOPPED_NEXT_PART = re.compile(
    r"^[^,;]*,\s*(?:(?:now|since|later|then|subsequently|which|was|were|has been|had been)\s+)*"
    r"(?:stopped|discontinued|withdrawn|ceased)\b",
    re.IGNORECASE,
)
#: A start the note dates is retold, not current: "started in Nov-2024".
_DATED = re.compile(r"\b(?:19|20)\d{2}\b")
_RESTART_AFTER = re.compile(r"\b(?:restarted|resumed)\b", re.IGNORECASE)
#: What makes an old record's line an order: "Plan: …", "Continue …", "Add tab …".
_ORDER_WORD = re.compile(
    r"\b(?:plan|continu(?:e|ed|ing)|start(?:ed)?|add(?:ed)?|prescribed?|advised|restart(?:ed)?|"
    r"resumed?)\b",
    re.IGNORECASE,
)
_CONTINUED_AFTER = re.compile(
    r"^(?:\s+\d[\d,.]*\s*[a-z]*)?(?:\s+(?:once|twice|thrice)?\s*(?:daily|od|bd|tds|hs))?\s+"
    r"(?:was\s+|is\s+|to\s+)?(?:continued?|restarted|resumed|started|added|ongoing)\b",
    re.IGNORECASE,
)
_CURRENT_VERB = re.compile(
    r"\b(?:re-?start(?:ed|ing|s)?|resum(?:e|ed|ing|es)|re-?introduc(?:e|ed|ing|es)|continu(?:e|ed|es|ing)|"
    r"go(?:ing)? back (?:to|on)|start(?:ed|ing|s)?|add(?:ed|ing|s)?|prescrib(?:e|ed|ing)|on|taking|takes|"
    r"take|still|give|given|giving|"
    r"current(?:ly)?|presently|advised|plan|rx|medications?|medicines?)\b",
    re.IGNORECASE,
)
_DOSE_AFTER = re.compile(r"^\s+\d[\d,.]*\s*(?:mg|mcg|microgram\w*|g|iu|units?|ml)\b", re.IGNORECASE)
_FORM_BEFORE = re.compile(
    r"\b(?:tabs?|tablets?|caps?|capsules?|inj|injection|syp|syrup)\.?\s+$", re.IGNORECASE
)
#: Words after a substance's name that make it a lab, a diagnosis or a diet, never the drug.
_NOT_THE_DRUG_AFTER = re.compile(
    r"^\s+(?:deficien\w*|stud(?:y|ies)|stores?|status|levels?|profile|overload|resistance|tests?|panel|"
    r"saturation|indices|sensitivity)\b",
    re.IGNORECASE,
)

_ROUTE_WORDS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"^(?:oral|orally|po|tabs?|tablets?|caps?|capsules?|syp|syrups?)$", re.I), "oral"),
    (
        re.compile(
            r"^(?:iv|i\.v\.|intravenous|intravenously|inj|injections?|infusions?|im|sc|subcutaneous)$",
            re.I,
        ),
        "parenteral",
    ),
    (re.compile(r"^(?:topical|gel|ointment|cream|lotion|shampoo)$", re.I), "topical"),
    (re.compile(r"^(?:inhaled|inhaler|nasal|spray|nebuli[sz]ed)$", re.I), "inhaled"),
)
_WORD_BEFORE = re.compile(r"([a-z.]*[a-z])\.?\s+$", re.IGNORECASE)
_WORD_AFTER = re.compile(r"^(?:\s+\d[\d,.]*\s*[a-z]*)?\s+([a-z.]+)", re.IGNORECASE)
_TAIL = re.compile(r"(?P<tail>(?:\s*\[[^\]]*\])*\s*[.!?]*\s*)$")
#: The verb a removed first item leaves for the next one: "Continue Tab X, Y" → "Continue Y".
_LIST_LEAD = re.compile(
    r"^(?P<lead>.*?\b(?:continu(?:e|ed|ing)|start(?:ed|ing)?|taking|takes|take|on|plan:|rx:)\s+)"
    r"(?:(?:tabs?|tablets?|caps?|capsules?|inj|oral)\.?\s+)?",
    re.IGNORECASE,
)
_NOT_A_LIST_ITEM = re.compile(
    r"^\s*(?:after|before|with|for|at|in|on|to|as|when|if|until|daily|once|twice|then|but|because|due)\b",
    re.IGNORECASE,
)
#: A list item a removed first item's verb can pass to: a drug's dose, form or frequency, or its one word.
_TAKES_THE_VERB = re.compile(
    r"^\s*\S+\s*(?:\[[^\]]*\])?\s*$"
    r"|\d\s*(?:mg|mcg|microgram\w*|g|iu|units?|ml)\b"
    r"|\b(?:tabs?|tablets?|caps?|capsules?|inj|injection|syp|syrup|od|bd|tds|hs|daily)\b",
    re.IGNORECASE,
)
_LIST_BREAK = re.compile(r"\s*(?:,|\+)\s*(?:and\s+)?|\s+and\s+", re.IGNORECASE)
_CLAUSE_BREAK = re.compile(r"\s*;\s*")


def _route_of_word(word: str) -> str | None:
    return next((route for pattern, route in _ROUTE_WORDS if pattern.match(word)), None)


def _mentions(text: str, entry: StoppedMedication) -> list[re.Match[str]]:
    """The places ``text`` names the drug by the route stopped: a stated other route is another drug."""
    found: list[re.Match[str]] = []
    pattern = rf"(?<![\w-]){re.escape(entry.drug)}(?![\w-])"
    for m in re.finditer(pattern, text, re.IGNORECASE):
        after = text[m.end() :]
        if _NOT_THE_DRUG_AFTER.match(after):
            continue
        if entry.route is not None and _stated_route(text[: m.start()], after) not in (
            None,
            entry.route,
        ):
            continue
        found.append(m)
    return found


def _stated_route(before: str, after: str) -> str | None:
    word = _WORD_BEFORE.search(before[-16:])
    route = _route_of_word(word.group(1)) if word else None
    if route:
        return route
    following = _WORD_AFTER.match(after[:40])
    if following and (route := _route_of_word(following.group(1))):
        return route
    # "iron sucrose 200 mg intravenous": a product's name, then its route.
    named = re.match(
        r"^\s+[a-z-]+(?:\s+\d[\d,.]*\s*[a-z]*)?\s+([a-z.]+)", after[:48], re.IGNORECASE
    )
    return _route_of_word(named.group(1)) if named else None


def _part_before(text: str, at: int) -> str:
    start = max(text.rfind(",", 0, at), text.rfind(";", 0, at), text.rfind("(", 0, at))
    return text[start + 1 : at]


def _part_after(text: str, end: int) -> str:
    rest = text[end:]
    stop = re.search(r"[,;]", rest)
    return rest[: stop.start()] if stop else rest


def stated_as_current(sentence: str, entry: StoppedMedication, *, history_section: bool) -> bool:
    """``sentence`` states the drug as current, continued or planned; see the module docstring."""
    plain = _BRACKET.sub(" ", sentence)
    lead = _RECORD_LEAD.match(plain)
    if lead:
        plain = plain[lead.end() :]
    if "?" in plain:
        return False
    for m in _mentions(plain, entry):
        before, after = plain[: m.start()], plain[m.end() :]
        if _NOT_CURRENT_BEFORE.search(_part_before(plain, m.start())):
            continue
        if _STOPPED_NEXT_PART.match(after):
            continue
        part_after = _part_after(plain, m.end())
        if _CONTINUED_AFTER.match(after):
            if _DATED.search(part_after) and not _RESTART_AFTER.search(part_after):
                continue
            return True
        if _NOT_CURRENT_AFTER.search(part_after):
            continue
        verbs = list(_CURRENT_VERB.finditer(before[before.rfind(";") + 1 :]))
        if verbs:
            clause = before[before.rfind(";") + 1 :]
            head = clause[: verbs[-1].start()]
            if not _NOT_CURRENT_BEFORE.search(head[max(head.rfind(","), head.rfind("(")) + 1 :]):
                return True
            continue
        if not history_section and (_DOSE_AFTER.match(after) or _FORM_BEFORE.search(before)):
            return True
    return False


def _cited_lines(sentence: str, texts: Mapping[str, Sequence[str]]) -> list[str]:
    lines: list[str] = []
    for bracket in _BRACKET.findall(sentence):
        for label in re.findall(r"(?<![\w-])[SA]\d+(?![\w-])", bracket):
            lines.extend(texts.get(label, ()))
    return lines


def _history_record(sentence: str, entry: StoppedMedication, history_section: bool) -> bool:
    """A history section's record label dated on or before the stop: what that record said then."""
    lead = _RECORD_LEAD.match(sentence)
    if not history_section or lead is None or entry.stopped_on is None:
        return False
    date = (lead.group("date") or "").strip()
    return bool(_ISO_DAY.match(date)) and date <= entry.stopped_on


def _kept_with_gap(
    sentence: str, entry: StoppedMedication, texts: Mapping[str, Sequence[str]]
) -> bool:
    """The record only planned the stop, or a cited line of this consultation says the patient takes it."""
    if entry.status != "stopped":
        return True
    return any(
        stated_as_current(line, entry, history_section=True)
        for line in _cited_lines(sentence, texts)
    )


def _split_outside_parentheses(text: str, pattern: re.Pattern[str]) -> list[tuple[str, str]]:
    """``text`` split where ``pattern`` matches outside a parenthesis or a citation's brackets:
    (separator before it, part)."""
    parts: list[tuple[str, str]] = []
    depth = at = index = 0
    separator = ""
    while index < len(text):
        char = text[index]
        depth += char in "(["
        depth -= char in ")]"
        if depth == 0 and (m := pattern.match(text, index)):
            parts.append((separator, text[at:index]))
            separator = m.group(0)
            at = index = m.end()
            continue
        index += 1
    parts.append((separator, text[at:]))
    return parts


def _clause_without_drug(clause: str, entry: StoppedMedication) -> str | None:
    """A ``;``-clause without the list item naming the drug, or ``None`` when it is no list: then the
    whole clause is the statement. The verb a removed first item leaves stays: "Continue X, Y"."""
    items = _split_outside_parentheses(clause, _LIST_BREAK)
    if len(items) < 2:
        return None
    named = [bool(_mentions(item, entry)) for _, item in items]
    kept = [items[i] for i, hit in enumerate(named) if not hit]
    if not kept or any(_NOT_A_LIST_ITEM.match(item) for _, item in kept):
        return None
    words_only = not any(re.search(r"\d", item) for _, item in kept)
    if words_only and any(len(item.split()) > 3 for _, item in kept):
        return None
    head = ""
    first = kept[0][1]
    if named[0]:
        lead = _LIST_LEAD.match(items[0][1])
        mention = _mentions(items[0][1], entry)[0]
        if lead and lead.end() <= mention.start() and _TAKES_THE_VERB.search(first):
            head = lead.group("lead")
        elif first:
            first = first[0].upper() + first[1:]
    return head + first + "".join(f"{sep}{item}" for sep, item in kept[1:])


def _without_drug(sentence: str, entry: StoppedMedication, *, history_section: bool) -> str | None:
    """``sentence`` without the statement of the drug, its record label and citations kept; ``None``
    when nothing else is left of it. Only a clause that states the drug as current is touched."""
    tail_m = _TAIL.search(sentence)
    tail = tail_m.group("tail") if tail_m else ""
    body = sentence[: len(sentence) - len(tail)] if tail else sentence
    lead_m = _RECORD_LEAD.match(body)
    lead = lead_m.group(0) if lead_m else ""
    body = body[len(lead) :]
    kept: list[str] = []
    for _, clause in _split_outside_parentheses(body, _CLAUSE_BREAK):
        if not stated_as_current(clause, entry, history_section=history_section):
            kept.append(clause)
        elif (shorter := _clause_without_drug(clause, entry)) is not None:
            kept.append(shorter)
    if not any(re.search(r"\w", clause) for clause in kept):
        return None
    return f"{lead}{'; '.join(clause.strip() for clause in kept)}{tail}"


@dataclass(frozen=True)
class Reviewed:
    """A sentence after the guard: ``None`` when it went, and a gap detail per drug removed."""

    text: str | None
    details: tuple[str, ...] = ()


def _stop_words(entry: StoppedMedication) -> str:
    if entry.status == "stopped":
        return f"an earlier record stopped it on {entry.stopped_on}"
    when = f" by {entry.stopped_on}" if entry.stopped_on else ""
    return f"an earlier record ({entry.source_date}) planned to stop it{when}"


def reviewed_sentence(
    sentence: str,
    register: Sequence[StoppedMedication],
    title: str,
    texts: Mapping[str, Sequence[str]],
) -> Reviewed:
    """The sentence with each stopped drug it states as current taken out (see the module docstring)."""
    history_section = bool(_HISTORY_TITLE.search(title))
    text: str | None = sentence
    details: list[str] = []
    for entry in register:
        if text is None:
            break
        if (
            not stated_as_current(text, entry, history_section=history_section)
            or _history_record(text, entry, history_section)
            or _kept_with_gap(text, entry, texts)
        ):
            continue
        details.append(
            f'{title} stated {entry.drug} as current ("{_BRACKET.sub("", text).strip()}"); '
            f"{_stop_words(entry)} and nothing since restarts it. Removed from the note: check before signing."
        )
        text = _without_drug(text, entry, history_section=history_section)
    return Reviewed(text, tuple(details))


#: Every gap this module raises says this; the gateway's coverage-gap categoriser reads the same
#: words as a medication gap, so it is safety-critical.
_STOPPED_GAP = re.compile(r"\ban earlier record (?:stopped it on|\([^)]*\) planned to stop it)\b")


def is_stopped_drug_gap(gap: CoverageGap) -> bool:
    return gap.kind == "ungrounded" and bool(_STOPPED_GAP.search(gap.detail))


_SENTENCE = re.compile(rf"(?<=[.!?]){NOT_AFTER_FORM}\s+")


def stopped_drug_gaps(
    plan: NotePlanV1,
    sections: Mapping[str, str],
    keys: Sequence[str],
    texts: Mapping[str, Sequence[str]],
) -> list[CoverageGap]:
    """A gap per section and drug the stored text still states as current. The check exempts neither a
    record label nor a date, unlike the stale-dose one. What it leaves is a history section's record
    that is no order: "Earlier record (2026-05-05): … controlled on metformin + glimepiride"."""
    gaps: list[CoverageGap] = []
    for key in keys:
        title = plan.heading_title(key)
        history_section = bool(_HISTORY_TITLE.search(title))
        sentences = [
            sentence
            for line in sections.get(key, "").split("\n")
            for sentence in _SENTENCE.split(line)
        ]
        for entry in plan.stopped_medications or ():
            stated = [
                sentence
                for sentence in sentences
                if stated_as_current(sentence, entry, history_section=history_section)
            ]
            current = [s for s in stated if not _history_record(s, entry, history_section)]
            old_orders = [s for s in stated if _history_record(s, entry, history_section)]
            if current:
                detail = (
                    f"{title} states {entry.drug} as current; {_stop_words(entry)}, and nothing "
                    "since restarts it: check before signing."
                )
            elif any(_ORDER_WORD.search(_BRACKET.sub(" ", s)) for s in old_orders):
                detail = (
                    f"{title} carries an old order for {entry.drug} with no word of its stop; "
                    f"{_stop_words(entry)}, and nothing since restarts it: check before signing."
                )
            else:
                continue
            gaps.append(CoverageGap(kind="ungrounded", section_key=key, detail=detail))
    return gaps
