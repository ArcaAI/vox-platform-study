"""TASK-1122 — what today's transcript changed or found, and the note leaves out, is named in a gap. Pure;
no model call. These checks only raise: a note is never edited on them, because a line of ASR is not a
safe thing to write, and they run on the note as it is stored, after every write-back.

* A dose change: "increased elmisartan from 40mg to 80mg", when no plan or medication sentence of this
  visit names the drug at its new dose. An old record's label does not count as stating it. The reverse,
  "I am not increasing pregabalin", raises a gap only if the note writes it increased.
* A result: "<test> positive" or "negative". The post-pass's own results restore reads a fixed list of test
  names (``_RESULT_TEXT``), which holds neither "antigen" nor "pylori", and no ledger fact carried it; that
  is why H. pylori stayed silent in the TASK-1118 run. So the test here is whatever stands before the
  outcome word, and the outcome has to close its clause: "negative bleeding" is no result.
* A treatment course: "pylori eradications … 14 days".

The note may spell a drug otherwise than ASR did (ASR "elmisartan", note "telmisartan"), so a name matches
by similarity, as close as ``consultation.note.clinicalGuards`` says. Questions and conditions are not changes.

:func:`reads_as_garbled` is for the ledger's write-back: a medication line whose number has no unit and
no frequency, a number with a leading zero, or a line that stops on a function word, is not a dose anyone
can read. The word lists are the grammar of the reader, like the post-pass's own. There is no drug lexicon.
"""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from difflib import SequenceMatcher

from harness.services.note_plan.denial_polarity import (
    _CLAUSE_WORDS,
    _sentences_of,
    _stem,
    transcript_lines,
)
from harness.services.note_plan.medication_status_guard import _BRACKET, _RECORD_LEAD
from harness.services.note_plan.models import CoverageGap, NotePlanV1
from harness.services.note_plan.normalise import normalise_text

_UNIT = r"(?:mg|mcg|microgram\w*|milligram\w*|g|gm|iu|units?|ml)"
_NUMBER = r"\d[\d,]*(?:\.\d+)?"
_NOT_A_DRUG = _CLAUSE_WORDS | frozenset(
    "dose doses weight sugar sugars pressure bp hba1c value level levels tablet tablets tab inj "
    "increase increased decrease decreased reduce reduced change changed".split()
)
_VERB_FIRST = re.compile(
    r"\b(?:increas\w*|decreas\w*|reduc\w*|rais\w*|lower\w*|chang\w*|titrat\w*)\s+(?:the\s+)?"
    r"(?:dose\s+of\s+)?(?:(?:tab|tablet|inj|injection|cap)\.?\s+)?"
    rf"(?P<drug>[a-z][a-z-]{{2,}})\s+(?:dose\s+)?from\s+(?P<old>{_NUMBER})\s*(?P<old_unit>{_UNIT})?\s+"
    rf"to\s+(?P<new>{_NUMBER})\s*(?P<unit>{_UNIT})\b"
)
_DRUG_FIRST = re.compile(
    rf"\b(?P<drug>[a-z][a-z-]{{2,}})\s+(?:dose\s+)?(?:(?:is|was|has been|being)\s+)?"
    r"(?:increased\s+|decreased\s+|reduced\s+|raised\s+|lowered\s+|changed\s+|titrated\s+)?"
    rf"from\s+(?P<old>{_NUMBER})\s*(?P<old_unit>{_UNIT})?\s+to\s+(?P<new>{_NUMBER})\s*(?P<unit>{_UNIT})\b"
)
_NOT_INCREASED = re.compile(
    r"\b(?:not|never|won't|wont|n't)\s+(?:be\s+|going\s+to\s+)?"
    r"(?P<verb>increas\w*|rais\w*|decreas\w*|reduc\w*)\s+(?:the\s+)?(?:dose\s+of\s+)?"
    r"(?P<drug>[a-z][a-z-]{2,})"
)
_NOTE_CHANGED = re.compile(
    r"\b(?:increas\w*|rais\w*|up-?titrat\w*|decreas\w*|reduc\w*|lower\w*)\b", re.IGNORECASE
)
_NOTE_NEGATED = re.compile(r"\b(?:not|no|never|without|n't)\b", re.IGNORECASE)
_NOT_A_CHANGE_BEFORE = re.compile(
    r"\b(?:if|should|may|might|could|would|consider\w*|thought|maybe|whether|unless|can we|shall we)\b"
    r"[^.;?]{0,60}$"
)
_NEGATED_BEFORE = re.compile(r"\b(?:not|no|never|won't)\s+(?:\w+\s+){0,2}$")
_PLAN_TITLE = re.compile(
    r"\b(?:plan|medications?|medicines?|drug|treatment|prescri\w*|management|advice)\b",
    re.IGNORECASE,
)
_OUTCOME = re.compile(r"\b(?:positive|negative|non-reactive|reactive|detected)\b")
_RESULT_WORD = re.compile(r"[a-z0-9][a-z0-9.+-]*|[^\s\w]")
_NOT_A_TEST = _CLAUSE_WORDS | frozenset(
    "and or patient family she he stay stays staying thinking think very about act".split()
)
_COURSE = re.compile(
    r"\b(?P<what>(?:[a-z-]+\s+){0,2}(?:eradications?|regimen|triple therapy|quadruple therapy|course))\b"
    r"[^.?;]{0,40}?\b(?P<count>\d+)\s*(?P<unit>day|week)s?\b"
)
_COURSE_NOTE = re.compile(r"\b(?:eradicat\w*|regimen|therapy|course)\b", re.IGNORECASE)
_KEY_GAP = re.compile(
    r"\bthe transcript (?:states|says)\b[^\n]*(?:check before signing\.)$",
)


def is_key_change_gap(gap: CoverageGap) -> bool:
    return gap.kind == "ungrounded" and bool(_KEY_GAP.search(gap.detail))


def _same(word: str, name: str, ratio: float | None) -> bool:
    """One thing, by spelling. ASR drops a letter ("elmisartan" for telmisartan, "tool" for stool), so how
    alike two words may be is configuration; with none, only the same word or stem is a match, so a change
    the note may hold is still raised."""
    return (
        word == name
        or (min(len(word), len(name)) >= 3 and _stem(word) == _stem(name))
        or (ratio is not None and SequenceMatcher(None, word, name).ratio() >= ratio)
    )


def _name_ratio(plan: NotePlanV1) -> float | None:
    guards = plan.clinical_guards
    return guards.key_changes.same_name_ratio if guards is not None else None


def _words(text: str) -> list[str]:
    return re.findall(r"[a-z][a-z-]+|\d", text)


@dataclass(frozen=True)
class _Current:
    sentence: str
    words: list[str]
    plain: str


def _current_sentences(text: str) -> list[_Current]:
    """The sentences of a section that speak for this visit: none an earlier record's label leads."""
    out: list[_Current] = []
    for line in text.split("\n"):
        for sentence, _ in _sentences_of(line):
            if not sentence.strip() or _RECORD_LEAD.match(sentence):
                continue
            plain = normalise_text(_BRACKET.sub(" ", sentence))
            out.append(_Current(sentence, _words(plain), plain))
    return out


def _dose_in(plain: str, value: str) -> bool:
    return bool(re.search(rf"(?<![\d.]){re.escape(value)}(?:\.0)?(?![\d])", plain))


def _home(plan: NotePlanV1, keys: Sequence[str]) -> list[str]:
    homes = [key for key in keys if _PLAN_TITLE.search(plan.heading_title(key))]
    return homes or list(keys)


def _is_condition(text: str, at: int) -> bool:
    before = text[:at]
    clause = before[max(before.rfind("."), before.rfind("?")) + 1 :]
    if _NOT_A_CHANGE_BEFORE.search(clause):
        return True
    end = re.search(r"[.!?]", text[at:])
    return end is not None and end.group(0) == "?"


def _today(plan: NotePlanV1) -> list[tuple[str, str]]:
    """The current encounter's lines, normalised: spoken numbers are digits, units one spelling."""
    lines = transcript_lines(plan)
    seqs = [line.seq for line in lines if line.seq is not None]
    last = max(seqs) if seqs else None
    return [
        (line.stored, normalise_text(line.text))
        for line in lines
        if last is None or line.seq in (None, last)
    ]


def _dose_change_gaps(
    plan: NotePlanV1,
    sections: Mapping[str, str],
    homes: Sequence[str],
    lines: Sequence[tuple[str, str]],
) -> list[CoverageGap]:
    gaps: list[CoverageGap] = []
    ratio = _name_ratio(plan)
    seen: set[tuple[str, str]] = set()
    current = [s for key in homes for s in _current_sentences(sections.get(key, ""))]
    for label, text in lines:
        for pattern in (_VERB_FIRST, _DRUG_FIRST):
            for m in pattern.finditer(text):
                drug, new = m.group("drug"), m.group("new").replace(",", "")
                if drug in _NOT_A_DRUG or _is_condition(text, m.start()):
                    continue
                if _NEGATED_BEFORE.search(text[: m.start()]) or (drug, new) in seen:
                    continue
                seen.add((drug, new))
                if any(
                    _dose_in(s.plain, new) and any(_same(w, drug, ratio) for w in s.words)
                    for s in current
                ):
                    continue
                old_unit = m.group("old_unit") or m.group("unit")
                gaps.append(
                    CoverageGap(
                        kind="ungrounded",
                        section_key=homes[0],
                        detail=(
                            f"{plan.heading_title(homes[0])} leaves out {drug} with a dose change the "
                            f"transcript states: from {m.group('old')} {old_unit} to {new} "
                            f"{m.group('unit')} [{label}]; check before signing."
                        ),
                    )
                )
    return gaps


def _not_increased_gaps(
    plan: NotePlanV1,
    sections: Mapping[str, str],
    keys: Sequence[str],
    lines: Sequence[tuple[str, str]],
) -> list[CoverageGap]:
    gaps: list[CoverageGap] = []
    ratio = _name_ratio(plan)
    seen: set[str] = set()
    for label, text in lines:
        for m in _NOT_INCREASED.finditer(text):
            drug = m.group("drug")
            if drug in _NOT_A_DRUG or drug in seen:
                continue
            seen.add(drug)
            for key in keys:
                for s in _current_sentences(sections.get(key, "")):
                    if not any(_same(w, drug, ratio) for w in s.words) or _NOTE_NEGATED.search(
                        s.plain
                    ):
                        continue
                    if _NOTE_CHANGED.search(s.plain):
                        gaps.append(
                            CoverageGap(
                                kind="ungrounded",
                                section_key=key,
                                detail=(
                                    f"{plan.heading_title(key)} states {drug} with a dose change, but "
                                    f"the transcript says it was not changed [{label}]; check before "
                                    "signing."
                                ),
                            )
                        )
    return gaps


def _results_in(text: str) -> list[tuple[list[str], str]]:
    """Each "<test> <outcome>" of a line whose outcome closes its clause."""
    found: list[tuple[list[str], str]] = []
    for m in _OUTCOME.finditer(text):
        if _is_condition(text, m.start()):
            continue
        after = text[m.end() :].lstrip()
        next_word = _RESULT_WORD.match(after)
        if (
            next_word
            and next_word.group(0)[0].isalnum()
            and next_word.group(0) not in _CLAUSE_WORDS
        ):
            continue
        test: list[str] = []
        for word in reversed(_RESULT_WORD.findall(text[: m.start()])[-4:]):
            if (
                not word[0].isalnum()
                or word in _NOT_A_TEST
                or word[0].isdigit()
                or word.endswith(".")
            ):
                break
            test.insert(0, word)
        if test and any(len(word) >= 3 for word in test):
            found.append((test, m.group(0)))
    return found


def _result_gaps(
    plan: NotePlanV1,
    sections: Mapping[str, str],
    keys: Sequence[str],
    lines: Sequence[tuple[str, str]],
) -> list[CoverageGap]:
    home = next(
        (k for k in keys if re.search(r"investigat|result|lab", plan.heading_title(k), re.I)),
        _home(plan, keys)[0],
    )
    current = [s for key in keys for s in _current_sentences(sections.get(key, ""))]
    seen: list[tuple[list[str], str]] = []
    gaps: list[CoverageGap] = []
    ratio = _name_ratio(plan)
    for label, text in lines:
        for test, outcome in _results_in(text):
            if any(o == outcome and set(test) <= set(words) for words, o in seen):
                continue
            seen.append((test, outcome))
            if any(
                outcome in s.plain and all(any(_same(w, t, ratio) for w in s.words) for t in test)
                for s in current
            ):
                continue
            gaps.append(
                CoverageGap(
                    kind="ungrounded",
                    section_key=home,
                    detail=(
                        f"{plan.heading_title(home)} leaves out a result the transcript states: "
                        f'"{" ".join(test)} {outcome}" [{label}]; check before signing.'
                    ),
                )
            )
    return gaps


def _course_gaps(
    plan: NotePlanV1,
    sections: Mapping[str, str],
    homes: Sequence[str],
    lines: Sequence[tuple[str, str]],
) -> list[CoverageGap]:
    current = [s for key in homes for s in _current_sentences(sections.get(key, ""))]
    seen: set[tuple[str, str]] = set()
    gaps: list[CoverageGap] = []
    for label, text in lines:
        for m in _COURSE.finditer(text):
            if _is_condition(text, m.start()):
                continue
            what = " ".join(dict.fromkeys(m.group("what").split()))
            head = _stem(what.split()[-1])
            count = m.group("count")
            if (head, count) in seen:
                continue
            seen.add((head, count))
            if any(_COURSE_NOTE.search(s.plain) and _dose_in(s.plain, count) for s in current):
                continue
            gaps.append(
                CoverageGap(
                    kind="ungrounded",
                    section_key=homes[0],
                    detail=(
                        f"{plan.heading_title(homes[0])} leaves out a treatment course with a dose "
                        f'schedule the transcript states: "{what} … {count} {m.group("unit")}s" '
                        f"[{label}]; check before signing."
                    ),
                )
            )
    return gaps


def key_change_gaps(
    plan: NotePlanV1, sections: Mapping[str, str], keys: Sequence[str]
) -> list[CoverageGap]:
    """What today's transcript changed or found that the stored ``sections`` do not state."""
    written = [key for key in keys if key in sections]
    lines = _today(plan)
    if not written or not lines:
        return []
    homes = _home(plan, written)
    return [
        *_dose_change_gaps(plan, sections, homes, lines),
        *_not_increased_gaps(plan, sections, written, lines),
        *_result_gaps(plan, sections, written, lines),
        *_course_gaps(plan, sections, homes, lines),
    ]


# A garbled ledger line ------------------------------------------------------------------------------

_DOSE_FOLLOWS = re.compile(
    rf"^\s*(?:{_UNIT}\b|%|x\b|×|/|times?\b|tablets?\b|tabs?\b|caps?\b|capsules?\b|puffs?\b|drops?\b|"
    r"sachets?\b|doses?\b|hours?\b|hrs?\b|days?\b|weeks?\b|months?\b|years?\b|od\b|bd\b|tds\b|qid\b|hs\b|"
    r"once\b|twice\b|thrice\b|daily\b|weekly\b|monthly\b|at night\b|in the morning\b|every\b|more\b|"
    r"to\s+\d)",
    re.IGNORECASE,
)
_LAST_WORD_DANGLES = re.compile(
    r"\b(?:no|not|after|before|the|of|on|in|at|to|and|or|with|for|from|by|a|an|as)\s*[.!?]*$",
    re.IGNORECASE,
)
_A_NUMBER = re.compile(r"(?<![\w.,-])(?P<number>\d+(?:[.,]\d+)*)(?![\w-])")
_GARBLED_KINDS = frozenset({"medication", "dose_change"})
_RECORD_ROLES = frozenset({"encounter_transcript", "attachment_transcript", "encounter_ledger"})


def _bound_by_a_record(plan: NotePlanV1, statement: str, number: str) -> bool:
    """A word of ``statement`` beside ``number`` in a record: a clinic's own short dose ("sitagliptin 100")."""
    names = [w for w in re.findall(r"[a-z][a-z-]{3,}", statement.lower()) if w not in _NOT_A_DRUG]
    for block in plan.blocks:
        if block.role in _RECORD_ROLES:
            continue
        text = block.content.lower()
        for name in names:
            if re.search(rf"\b{re.escape(name)}\s+(?:\w+\s+)?{re.escape(number)}\b", text):
                return True
    return False


def reads_as_garbled(plan: NotePlanV1, kind: str, statement: str) -> bool:
    """A medication line no one can read as a dose; see the module docstring."""
    if kind not in _GARBLED_KINDS:
        return False
    normal = normalise_text(statement).strip()
    if _LAST_WORD_DANGLES.search(normal):
        return True
    for m in _A_NUMBER.finditer(normal):
        number = m.group("number")
        if number.startswith("0") and len(number) > 1 and "." not in number:
            return True
        if not _DOSE_FOLLOWS.match(normal[m.end() :]) and not _bound_by_a_record(
            plan, normal, number
        ):
            return True
    return False


def garbled_fact_detail(kind: str, statement: str, labels: Sequence[str]) -> str:
    """Opens with the words the gateway reads a missing fact's kind from, so a medication is safety-critical."""
    cited = f" [{', '.join(labels)}]" if labels else ""
    return (
        f'{kind} fact is not stated: the ledger line "{statement}"{cited} reads as garbled speech, so '
        "it was not written. Check it against the audio before signing."
    )
