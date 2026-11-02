"""TASK-1122 — a symptom the transcript denies is not written as present. Pure; no model call, and it
does not read the NER's assertion, which is always PRESENT.

The transcript is read as one stream of words, so it works on labelled clean text and on live ASR, which
has no speakers and often no "?" and cuts a sentence across segments. A mention of a finding is one of:

* **stated** — a verb, a patient's line, or "a little …" says so. It wins over any denial: the guard never
  removes what someone said the patient has, before or after the denial.
* **denied** — "no bone pain", "not sweating". A denial scoped to a time or place ("no pain at rest",
  "no fever now") says nothing of the finding, so nothing is done on it.
* **asked** — a question, or a run of nouns with no verb ("Dry eyes dry mouth Hair loss"), which in live
  ASR is what a doctor's list of questions looks like. It is read by what follows it: "none of these" and
  "No Sir" deny the whole run, "yes" keeps it, and an answer naming one item decides that item only
  ("actually, I gained a little weight" settles weight loss). With no answer the sentence stays and raises
  a gap, because "New bone pain new lump" may be a doctor's "no" that ASR wrote as "new": that case waits
  for ASR, and no rule here can tell.

:func:`denied_findings_out` removes a denied item from the note with a gap carrying its words, and only
that item. It leaves a negated sentence, advice ("return if …"), a relative's history and an earlier
record that cites no line of this consultation.

Allergy: dropping a true allergy is worse than keeping a false one, so nothing here removes an allergy. A
denial read under an allergy heading ("no penicillin, I will give azithromycin"), and a sentence citing
lines with no allergy wording ("Penicillin made my lips swell", ORTH's "do not … anac, or any such pain
killers"), stay with a gap. DIET's "food allergies … milk wheat nuts" was asked, so it has only the list's.
A finding a later line mentions again with no denial ("Any fever? No. Actually fever last night") stays
with a gap too.

The word lists below are the grammar of the reader, like the post-pass's own; there is no symptom lexicon.
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from typing import Literal

from harness.services.note_plan.medication_status_guard import (
    NOT_AFTER_FORM,
    _BRACKET,
    _RECORD_LEAD,
    _TAIL,
    _split_outside_parentheses,
)
from harness.services.note_plan.models import CoverageGap, NotePlanV1

_NOT_DISCUSSED = "Not discussed"
_ROW = re.compile(r"^\s*\[(?P<label>[SA]\d+)(?P<rest>[^\]]*)\]\s*(?P<text>.*)$")
_ENCOUNTER = re.compile(r"\bE(\d+)\b")
_PATIENT_SIDE = re.compile(
    r"\b(?:patient|companion|relative|family|wife|husband|mother|father|son|daughter|carer|caregiver|"
    r"attendant)\b",
    re.IGNORECASE,
)
_CLINICIAN = re.compile(r"\b(?:doctor|dr|clinician|physician|consultant|nurse)\b", re.IGNORECASE)
_TOKEN = re.compile(r"[^\W\d_]+(?:['’-][^\W\d_]+)*|\d+(?:[.,]\d+)*|[?.!;,:]")
_HARD_BOUNDARY = frozenset("?.!;:\n")

_NEGATION = frozenset("no not never without denies denied deny nil nor don't didn't cannot".split())
#: Words a denial may pass over on its way to the thing denied: "I do not have any fever".
_NEGATION_PASSES = frozenset(
    "any have had get got feel felt notice noticed experience a an the of or and also really".split()
)
#: Words that end a denial's reach, and a run of nouns. Function words: a noun run holds none of them.
_CLAUSE_WORDS = frozenset(
    "i you he she it we they me my your his her our their this that these those is are am was were be "
    "been being do does did have has had having will would can could should may might must shall a an "
    "the to of in on at by for from with as if when while after before because since until then than so "
    "now please tell take taking took go going come came any all some what which who how why where "
    "there here also still only just but however though actually really very much more most ok okay "
    "thank thanks yes yeah yep no not none nothing never nope nonetheless sometimes".split()
)
_PERSON_WORDS = frozenset("i you he she we they".split())
_ANSWER_FILLER = frozenset("dr doctor sir madam mam maam please".split())
#: What follows a denied thing and says the denial is about that time or place only.
_SCOPED_AFTER = frozenset(
    "at on during when while after with in since now today currently anymore nowadays these right "
    "presently before until for".split()
)
_ANSWER_WORDS = frozenset("no none nothing nope never not yes yeah yep all".split())
_QUESTION_LEAD = frozenset({"any", "ever"})
_QUESTION_BIGRAM = frozenset(
    {
        ("do", "you"),
        ("did", "you"),
        ("does", "it"),
        ("does", "she"),
        ("does", "he"),
        ("have", "you"),
        ("are", "you"),
        ("is", "there"),
        ("are", "there"),
        ("how", "about"),
        ("what", "about"),
    }
)
_STATED_LEAD = frozenset("yes only just little some mild slight bit occasional still".split())
_PREDICATE_BEFORE = frozenset(
    "have has had having get gets got getting feel feels felt notice noticed developed started "
    "complains complaining suffer suffering my is are was were am".split()
)
_PREDICATE_AFTER = frozenset(
    "is are was were started began begins comes came persists worse better there present".split()
)
#: Words an answer names against a listed item: "weight loss", "actually, I gained".
_LESS = frozenset("loss lost reduced decreased less".split())
_MORE = frozenset("gain gained increased more".split())
#: How far after a list its answer can sit, in words. ASR's restarts fill this quickly.
_ANSWER_SPAN = 14
#: A later mention these lead is a condition, and takes no denial back: "come back if the fever returns".
_CONDITION_LEAD = frozenset("if unless whether should".split())
_CONDITION_REACH = 4
#: A run this short is a phrase, and no list to ask about. An explicit answer decides any run.
_LIST_WORDS = 3

_NOTE_NEGATION = re.compile(
    r"\b(?:no|not|never|without|denies|denied|deny|negative|nil|none|absent|absence|free of|resolved|"
    r"ruled? out|rules out)\b|n't\b",
    re.IGNORECASE,
)
_NOT_A_FINDING_CLAUSE = re.compile(
    r"\b(?:if|unless|should|in case|watch|warn\w*|red flags?|return\w*|report to|come back|advis\w*|"
    r"counsel\w*|educat\w*|risk of|screen\w*|asks?|asked|asking|whether|prevent\w*|avoid\w*|monitor\w*|"
    r"check\w*|exclude|mother|father|parents?|family|neighbou?r|sister|brother|son|daughter|wife|"
    r"husband|aunt|uncle|grand\w+|cousin|sibling\w*)\b",
    re.IGNORECASE,
)
_SKIPPED_TITLE = re.compile(
    r"\b(?:family|plan|education|counsel\w*|consent|follow|medications?|medicines?|drug|"
    r"investigations?|results?|advice|instructions?|orders?|recorded facts|patient details|"
    r"demographics?|summary|discussion|interpretation|options|remarks?)\b",
    re.IGNORECASE,
)
#: Where a list with no answer is worth a gap. Anywhere else, an ASR noun run is only noise.
_FINDING_TITLE = re.compile(
    r"\b(?:complaints?|symptoms?|illness|history|review of systems|ros|subjective|presenting|allerg\w*|"
    r"comorbidit\w*)\b",
    re.IGNORECASE,
)
_ITEM_FILLER = frozenset(
    "a an the she he they patient pt has have had having report reports reported states stated "
    "experience experienced experiences experiencing also complains complained complaining complaint "
    "complaints presents presented presenting with history of known and or c/o h/o".split()
)
_NOT_A_THING = frozenset(
    "problem problems issue issues worry worries idea change changes time need questions question "
    "doctor sir".split()
)
_LIST_SPLIT = re.compile(r"\s*,\s*(?:and\s+|or\s+)?|\s+(?:and|or)\s+", re.IGNORECASE)
_CLAUSE_SPLIT = re.compile(r"\s*;\s*")
_SENTENCE_SPLIT = re.compile(rf"(?<=[.!?])(?<!\b[A-Z]\.){NOT_AFTER_FORM}(\s+)")
_CITATIONS_ONLY = re.compile(r"^(?:\s*\[[^\]]*\])+\s*[.!?]*\s*$")
_CITED_LABEL = re.compile(r"(?<![\w-])[SA]\d+(?![\w-])")
_WORDS = re.compile(r"[^\W\d_]+(?:['’/-][^\W\d_]+)*|\d")

#: A heading only about allergies. "Medications & Allergies" holds other things, so there a sentence has
#: to state the allergy itself.
_ALLERGY_TITLE = re.compile(r"\ballerg", re.IGNORECASE)
_NOT_ONLY_ALLERGY_TITLE = re.compile(
    r"\b(?:medic\w*|drugs?|treatment|history|examination|vitals?|plan)\b", re.IGNORECASE
)
_ALLERGY_STATED = re.compile(r"\ballerg|\bintoleran|\banaphyla", re.IGNORECASE)
_ALLERGY_ASKED = re.compile(r"\ballerg", re.IGNORECASE)
_ALLERGY_WORDING = re.compile(
    r"\ballerg|\bnkda\b|\bnkfa\b|\banaphyla|\bintoleran|\breact|\brash|\bhives\b|\bsuit\b|\bsuits\b|"
    r"\bcan(?:not|'t)\s+take\b|\bgives?\s+me\b|\bgave\s+me\b",
    re.IGNORECASE,
)
#: How many lines back an allergy question can sit from the line that answers it.
_ASKED_LINES_BACK = 2

_DENIED_GAP = re.compile(r"\b(?:Removed from the note|Kept in the note): check before signing\.$")
_UNANSWERED_GAP = re.compile(r"\bfrom a spoken list with no answer\b")


def is_polarity_gap(gap: CoverageGap) -> bool:
    """Every gap this module raises: they are the stored note's, whatever the coverage check could read."""
    return gap.kind == "ungrounded" and bool(
        _UNANSWERED_GAP.search(gap.detail)
        or (
            _DENIED_GAP.search(gap.detail)
            and re.search(r"\bas present, but\b|\bstates an allergy to\b", gap.detail)
        )
    )


@dataclass(frozen=True)
class TranscriptLine:
    label: str  # ``S7``
    stored: str  # ``S7 E1``, as a citation stores it
    seq: int | None
    speaker: Literal["patient", "clinician"] | None
    text: str


def transcript_lines(plan: NotePlanV1) -> list[TranscriptLine]:
    """The consultation's spoken lines in order. A speaker only when the row's label names one."""
    lines: list[TranscriptLine] = []
    for block in plan.blocks:
        if block.role not in ("encounter_transcript", "attachment_transcript"):
            continue
        for row in block.content.splitlines():
            m = _ROW.match(row)
            if not m:
                continue
            rest = m.group("rest")
            seq = _ENCOUNTER.search(rest)
            speaker: Literal["patient", "clinician"] | None = None
            if _PATIENT_SIDE.search(rest):
                speaker = "patient"
            elif _CLINICIAN.search(rest):
                speaker = "clinician"
            label = m.group("label")
            lines.append(
                TranscriptLine(
                    label,
                    f"{label} E{seq.group(1)}" if seq else label,
                    int(seq.group(1)) if seq else None,
                    speaker,
                    m.group("text"),
                )
            )
    return lines


def _stem(word: str) -> str:
    word = word.lower().replace("’", "'")
    return word[:-1] if len(word) > 3 and word.endswith("s") and not word.endswith("ss") else word


@dataclass(frozen=True)
class _Token:
    word: str
    stem: str
    line: int
    punctuation: bool


Polarity = Literal["stated", "denied", "contested", "unanswered", "unknown"]


@dataclass(frozen=True)
class Reading:
    """What the transcript says of one thing: ``evidence`` is the words, ``label`` their line."""

    polarity: Polarity
    evidence: str = ""
    label: str = ""


def _latin(word: str) -> bool:
    return word.isascii()


class TranscriptPolarity:
    """The transcript as a stream of words. Words of another script read as nothing: ASR drops them between
    the words of one English phrase."""

    def __init__(self, lines: Sequence[TranscriptLine]) -> None:
        self.lines = list(lines)
        self.tokens: list[_Token] = []
        for index, line in enumerate(self.lines):
            for m in _TOKEN.finditer(line.text):
                word = m.group(0)
                if not _latin(word.replace("’", "'")):
                    continue
                self.tokens.append(_Token(word.lower(), _stem(word), index, word in "?.!;,:"))
            # A line with a known speaker ends where it ends; an ASR segment does not.
            if line.speaker is not None:
                self.tokens.append(_Token("\n", "\n", index, True))
        self._named = self._named_denials()

    # Reading one thing ------------------------------------------------------------------------------

    def reading(self, stems: Sequence[str]) -> Reading:
        stems = list(stems)
        denied: Reading | None = None
        unanswered: Reading | None = None
        for start, end in self._mentions(stems):
            found = self._read_mention(start, end, stems)
            if found.polarity == "stated":
                return found
            if found.polarity == "denied" and denied is None:
                denied = found
            elif (
                found.polarity in ("unknown", "unanswered")
                and denied
                and self._mentioned_again(start)
            ):
                # "Any fever? No. Actually fever last night": the denial is no longer the last word.
                return Reading("contested", denied.evidence, denied.label)
            if found.polarity == "unanswered" and unanswered is None:
                unanswered = found
        return denied or unanswered or Reading("unknown")

    def _mentioned_again(self, start: int) -> bool:
        """A mention after a denial, neither negated, asked, nor conditional."""
        if self._negation_before(start) is not None or self._asked_by_lead(start):
            return False
        lead = (t.word for t in self.tokens[max(0, start - _CONDITION_REACH) : start])
        if any(word in _CONDITION_LEAD for word in lead):
            return False
        for token in self.tokens[start + 1 :]:
            if token.word == "?":
                return False
            if token.word in _HARD_BOUNDARY:
                break
        return True

    def named_denials(self) -> list[tuple[str, ...]]:
        return list(self._named)

    def _mentions(self, stems: Sequence[str]) -> Iterable[tuple[int, int]]:
        """Each place the words stand in order; one other word may sit between two of them."""
        for start, token in enumerate(self.tokens):
            if token.punctuation or token.stem != stems[0]:
                continue
            at = start
            for stem in stems[1:]:
                for step in (1, 2):
                    next_at = at + step
                    if next_at >= len(self.tokens) or self.tokens[next_at].word in _HARD_BOUNDARY:
                        next_at = -1
                        break
                    if self.tokens[next_at].stem == stem:
                        break
                    if self.tokens[next_at].punctuation:
                        next_at = -1
                        break
                else:
                    next_at = -1
                if next_at < 0:
                    break
                at = next_at
            else:
                yield start, at

    def _read_mention(self, start: int, end: int, stems: Sequence[str]) -> Reading:
        negation = self._negation_before(start)
        if negation is not None:
            following = self._word_after(end)
            if following in _SCOPED_AFTER:
                return Reading("unknown")
            if following in _PREDICATE_AFTER:
                return self._stated(start, end)
            return self._denied(negation, end)
        # "troponin are normal", "bruises have coming": a function word inside the mention is a sentence.
        if any(t.word in _CLAUSE_WORDS for t in self.tokens[start + 1 : end]):
            return self._stated(start, end)
        speaker = self.lines[self.tokens[start].line].speaker
        questioned = self._asked_by_lead(start)
        before = self._word_before(start)
        if not questioned and speaker == "patient":
            return self._stated(start, end)
        if not questioned and before in _STATED_LEAD:
            return self._stated(start, end)
        if not questioned and (
            before in _PREDICATE_BEFORE or self._word_after(end) in _PREDICATE_AFTER
        ):
            return self._stated(start, end)
        return self._read_asked(start, end, stems)

    def _read_asked(self, start: int, end: int, stems: Sequence[str]) -> Reading:
        run_start, run_end = self._run_around(start, end)
        if self._word_after(run_end) in _PREDICATE_AFTER:
            return self._stated(start, end)
        if not self._asked_by_lead(start) and self._in_a_sentence(run_start):
            return Reading("unknown")
        answer = self._answer_after(run_end)
        if answer is not None:
            verdict, at, stop = answer
            if verdict == "yes":
                return self._stated(at, stop)
            return self._denied(at, stop)
        if tuple(stems) in self._named:
            found = self._find_named_answer(stems[0], run_end)
            if found is not None:
                return self._denied(*found)
        words = {
            t.stem
            for t in self.tokens[run_start : run_end + 1]
            if not t.punctuation and t.word not in ("and", "or")
        }
        if len(words) < _LIST_WORDS:
            return Reading("unknown")
        return Reading(
            "unanswered",
            self._text(run_start, run_end),
            self.lines[self.tokens[start].line].stored,
        )

    # The stream -------------------------------------------------------------------------------------

    def _text(self, start: int, end: int) -> str:
        return " ".join(t.word for t in self.tokens[start : end + 1] if not t.punctuation)

    def _denied(self, start: int, end: int) -> Reading:
        return Reading("denied", self._text(start, end), self.lines[self.tokens[start].line].stored)

    def _stated(self, start: int, end: int) -> Reading:
        return Reading("stated", self._text(start, end), self.lines[self.tokens[start].line].stored)

    def _word_before(self, at: int) -> str:
        if at <= 0 or self.tokens[at - 1].punctuation:
            return ""
        return self.tokens[at - 1].word

    def _word_after(self, at: int) -> str:
        if at + 1 >= len(self.tokens) or self.tokens[at + 1].punctuation:
            return ""
        return self.tokens[at + 1].word

    def _negation_before(self, start: int) -> int | None:
        """The word denying the thing at ``start``: right before it, or across a written list ("no fever,
        weight loss or sweats"). ASR's run-on "no effusion calcium" denies the effusion and says nothing
        of the calcium, so a word with no separator after it ends the reach."""
        adjacent = 0
        separated = comma_only = False
        for at in range(start - 1, max(-1, start - 11), -1):
            token = self.tokens[at]
            if token.punctuation:
                if token.word != ",":
                    return None
                comma_only = comma_only or not separated
                adjacent, separated = 0, True
                continue
            if token.word in _NEGATION:
                # A comma carries a denial only in a list that closes: "no fever, cough or sweats",
                # never "no fever, cough for three days".
                return at if not comma_only or self._list_closes_after(start) else None
            if token.word in _NEGATION_PASSES:
                if token.word in ("and", "or"):
                    adjacent, separated = 0, True
                continue
            if token.word in _CLAUSE_WORDS or not separated:
                return None
            adjacent += 1
            if adjacent > 3:
                return None
        return None

    def _list_closes_after(self, start: int) -> bool:
        for token in self.tokens[start + 1 :]:
            if token.word in _HARD_BOUNDARY:
                return False
            if token.word in ("or", "nor"):
                return True
        return False

    def _asked_by_lead(self, start: int) -> bool:
        words: list[str] = []
        for at in range(start - 1, max(-1, start - 9), -1):
            token = self.tokens[at]
            if token.punctuation and token.word != ",":
                break
            if not token.punctuation:
                words.insert(0, token.word)
        if any(word in _QUESTION_LEAD for word in words):
            return True
        return any(pair in _QUESTION_BIGRAM for pair in zip(words, words[1:], strict=False))

    def _in_a_sentence(self, run_start: int) -> bool:
        """A person's word just before the run: "I am sending you for ECG, troponin" is no list."""
        for at in range(run_start - 1, max(-1, run_start - 7), -1):
            token = self.tokens[at]
            if token.punctuation and token.word != ",":
                return False
            if token.word in _PERSON_WORDS:
                return True
        return False

    def _run_around(self, start: int, end: int) -> tuple[int, int]:
        """The stretch of nouns around a mention: no function word, no sentence end inside it."""
        first = start
        for at in range(start - 1, -1, -1):
            token = self.tokens[at]
            if token.punctuation and token.word != ",":
                break
            if token.word in _CLAUSE_WORDS or token.word[0].isdigit():
                break
            if not token.punctuation:
                first = at
        last = end
        for at in range(end + 1, len(self.tokens)):
            token = self.tokens[at]
            if token.punctuation and token.word != ",":
                break
            if token.word in _CLAUSE_WORDS or token.word[0].isdigit():
                break
            if not token.punctuation:
                last = at
        return first, last

    def _answer_after(self, run_end: int) -> tuple[Literal["no", "yes"], int, int] | None:
        """The answer directly after a run, past a vocative and its punctuation: the whole run's."""
        at = run_end + 1
        while at < len(self.tokens) and (
            self.tokens[at].punctuation
            or self.tokens[at].word in _ANSWER_FILLER
            or self._set_off_by_comma(at)
        ):
            at += 1
        if at >= len(self.tokens):
            return None
        token = self.tokens[at]
        speaker = self.lines[token.line].speaker
        if speaker == "clinician":
            return None
        following = self._next_word(at)
        if token.word in ("none", "nothing", "nope", "never"):
            return "no", at, min(at + 2, len(self.tokens) - 1)
        if token.word == "not" and following == "at":
            return "no", at, min(at + 2, len(self.tokens) - 1)
        if token.word == "no" and (
            following is None or following in _ANSWER_FILLER or following in _CLAUSE_WORDS
        ):
            return "no", at, at + 1 if following in _ANSWER_FILLER else at
        if token.word in ("yes", "yeah", "yep"):
            return "yes", at, at
        if token.word == "all" and following == "of":
            return "yes", at, at
        return None

    def _set_off_by_comma(self, at: int) -> bool:
        """A function word and its comma before an answer: "however, none of these"."""
        word = self.tokens[at].word
        if word not in _CLAUSE_WORDS or word in _ANSWER_WORDS or at + 1 >= len(self.tokens):
            return False
        return self.tokens[at + 1].word == ","

    def _next_word(self, at: int) -> str | None:
        """The word right after ``at``, or ``None`` at a sentence end or the end of the stream."""
        at += 1
        if at >= len(self.tokens) or self.tokens[at].punctuation:
            return None
        return self.tokens[at].word

    def _named_denials(self) -> list[tuple[str, ...]]:
        """The items an answer names against their own words: "weight loss … I gained a little weight"."""
        named: list[tuple[str, ...]] = []
        for at, token in enumerate(self.tokens):
            if token.punctuation or token.stem not in _LESS or at == 0:
                continue
            head = self.tokens[at - 1]
            if head.punctuation or head.word in _CLAUSE_WORDS:
                continue
            if self._find_named_answer(head.stem, at) is not None:
                pair = (head.stem, token.stem)
                if pair not in named:
                    named.append(pair)
        return named

    def _find_named_answer(self, head: str, at: int) -> tuple[int, int] | None:
        more: int | None = None
        words = 0
        for index in range(at + 1, len(self.tokens)):
            token = self.tokens[index]
            if token.word == "?":
                return None
            if token.punctuation:
                continue
            words += 1
            if words > _ANSWER_SPAN:
                return None
            if token.stem in _MORE and more is None:
                before = self.tokens[index - 1].word if index else ""
                if before not in _NEGATION:
                    more = index
            if more is not None and token.stem == head:
                return more, index
        return None


# The note's side ------------------------------------------------------------------------------------


def _item_stems(item: str) -> list[str]:
    words = [w.lower() for w in _WORDS.findall(_BRACKET.sub(" ", item))]
    return [_stem(w) for w in words if w not in _ITEM_FILLER]


def _speakable(stems: Sequence[str]) -> bool:
    """An item the transcript can be asked about: short, with no number, and a thing."""
    if not stems or len(stems) > 5:
        return False
    if any(s[0].isdigit() or len(s) < 2 or s in _CLAUSE_WORDS for s in stems):
        return False
    return not all(s in _NOT_A_THING for s in stems)


def _phrase_pattern(stems: Sequence[str]) -> re.Pattern[str]:
    body = r"[\s,]+".join(rf"{re.escape(stem)}\w*" for stem in stems)
    return re.compile(rf"(?<![\w-]){body}(?![\w-])", re.IGNORECASE)


def _tidy(text: str) -> str:
    text = re.sub(r"\s{2,}", " ", text)
    text = re.sub(r"\s+([,;.])", r"\1", text)
    return text.strip(" ,;")


@dataclass(frozen=True)
class Reviewed:
    """A sentence after the guard: ``None`` when nothing of it is left; a gap detail per item it read."""

    text: str | None
    details: tuple[str, ...] = ()


def _terms_of(item: str, polarity: TranscriptPolarity) -> list[list[str]]:
    """The things one list item names: itself, or its parts when an answer named one of them alone. ASR
    writes "feeling hot weight loss" with nothing between the two."""
    stems = _item_stems(item)
    for named in polarity.named_denials():
        for at in range(len(stems) - len(named) + 1):
            if tuple(stems[at : at + len(named)]) == named and len(stems) > len(named):
                parts = [stems[:at], list(named), stems[at + len(named) :]]
                return [part for part in parts if part]
    return [stems]


def _review_clause(
    clause: str, title: str, polarity: TranscriptPolarity, *, allergy: bool = False
) -> tuple[str | None, list[str]]:
    if _NOT_A_FINDING_CLAUSE.search(_BRACKET.sub(" ", clause)):
        return clause, []
    parts = _split_outside_parentheses(clause, _LIST_SPLIT)
    kept: list[tuple[str, str]] = []
    details: list[str] = []
    negated = False
    lead = ""
    removed = False
    for separator, part in parts:
        negated = negated or bool(_NOTE_NEGATION.search(_BRACKET.sub(" ", part)))
        if negated:
            kept.append((separator, part))
            continue
        current = part
        gone_whole = False
        for stems in _terms_of(part, polarity):
            if not _speakable(stems):
                continue
            reading = polarity.reading(stems)
            match = _phrase_pattern(stems).search(current)
            shown = match.group(0) if match else " ".join(stems)
            if reading.polarity == "contested" or (reading.polarity == "denied" and allergy):
                why = (
                    "an allergy is not removed on a denial"
                    if allergy
                    else "a later line mentions it with no denial"
                )
                details.append(
                    f'{title} states "{shown}" as present, but {reading.label} answers it no '
                    f'("{reading.evidence}"), and {why}. Kept in the note: check before signing.'
                )
            elif reading.polarity == "denied":
                removed = True
                details.append(
                    f'{title} stated "{shown}" as present, but {reading.label} answers it no '
                    f'("{reading.evidence}"). Removed from the note: check before signing.'
                )
                if match is not None:
                    before = current[: match.start()]
                    if not lead and not kept and not _item_stems(before):
                        lead = before
                    current = _tidy(f"{before}{current[match.end() :]}")
                if not _item_stems(current):
                    gone_whole = True
            elif reading.polarity == "unanswered" and _FINDING_TITLE.search(title):
                details.append(
                    f'{title} states "{shown}" from a spoken list with no answer '
                    f'("{reading.evidence}") [{reading.label}]; it may be a question, not a '
                    "finding: check before signing."
                )
        if not gone_whole:
            kept.append((separator, current))
    if not removed:
        return clause, details
    if not kept:
        return None, details
    first = f"{lead}{kept[0][1]}" if lead else kept[0][1]
    text = first + "".join(f"{sep}{part}" for sep, part in kept[1:])
    return (_tidy(text) or None), details


def _review_finding(
    sentence: str, title: str, polarity: TranscriptPolarity, *, allergy: bool = False
) -> Reviewed:
    if "?" in _BRACKET.sub(" ", sentence):
        return Reviewed(sentence)
    tail_m = _TAIL.search(sentence)
    tail = tail_m.group("tail") if tail_m else ""
    body = sentence[: len(sentence) - len(tail)] if tail else sentence
    lead_m = _RECORD_LEAD.match(body)
    lead = lead_m.group(0) if lead_m else ""
    # An earlier record speaks for itself, unless it cites this consultation's own lines.
    if lead and not _CITED_LABEL.search(" ".join(_BRACKET.findall(sentence))):
        return Reviewed(sentence)
    body = body[len(lead) :]
    kept: list[str] = []
    details: list[str] = []
    changed = False
    for _, clause in _split_outside_parentheses(body, _CLAUSE_SPLIT):
        text, found = _review_clause(clause, title, polarity, allergy=allergy)
        details.extend(found)
        if text != clause:
            changed = True
        if text is not None:
            kept.append(text)
    if not changed:
        return Reviewed(sentence, tuple(details))
    if not any(_item_stems(clause) for clause in kept):
        return Reviewed(None, tuple(details))
    return Reviewed(f"{lead}{'; '.join(kept)}{tail}", tuple(details))


def _states_allergy(sentence: str, title: str) -> bool:
    """Under a heading only about allergies, or a sentence saying so itself."""
    allergy_heading = _ALLERGY_TITLE.search(title) and not _NOT_ONLY_ALLERGY_TITLE.search(title)
    return bool(allergy_heading or _ALLERGY_STATED.search(_BRACKET.sub(" ", sentence)))


def _review_allergy(
    sentence: str,
    title: str,
    lines: Sequence[TranscriptLine],
) -> Reviewed:
    """A sentence stating an allergy, with the lines it cites holding none: see the module docstring."""
    plain = _BRACKET.sub(" ", sentence)
    if not _states_allergy(sentence, title):
        return Reviewed(sentence)
    if _NOTE_NEGATION.search(plain) and _ALLERGY_STATED.search(plain):
        return Reviewed(sentence)
    if plain.strip().rstrip(".").lower() == _NOT_DISCUSSED.lower():
        return Reviewed(sentence)
    cited = set(_CITED_LABEL.findall(" ".join(_BRACKET.findall(sentence))))
    at = [index for index, line in enumerate(lines) if line.label in cited]
    if not at:
        return Reviewed(sentence)
    for index in at:
        if _ALLERGY_WORDING.search(lines[index].text):
            return Reviewed(sentence)
        before = lines[max(0, index - _ASKED_LINES_BACK) : index]
        if any(_ALLERGY_ASKED.search(line.text) for line in before):
            return Reviewed(sentence)
    words = _tidy(plain).rstrip(".")
    label = lines[at[0]].stored
    return Reviewed(
        sentence,
        (
            f'{title} states an allergy to "{words}", but {label} holds no allergy wording. '
            "Kept in the note: check before signing.",
        ),
    )


def reviewed_sentence(
    sentence: str,
    title: str,
    polarity: TranscriptPolarity,
) -> Reviewed:
    """The sentence after the allergy-support and denial reads. Neither removes an allergy."""
    allergy = _review_allergy(sentence, title, polarity.lines)
    if _SKIPPED_TITLE.search(title):
        return allergy
    stated = _states_allergy(sentence, title)
    finding = _review_finding(sentence, title, polarity, allergy=stated)
    return Reviewed(finding.text, (*allergy.details, *finding.details))


def _sentences_of(line: str) -> list[tuple[str, str]]:
    """A line's sentences with the space after each; a citation closing the sentence before stays with it."""
    pieces = _SENTENCE_SPLIT.split(line)
    out: list[tuple[str, str]] = []
    for at in range(0, len(pieces), 2):
        text = pieces[at]
        separator = pieces[at + 1] if at + 1 < len(pieces) else ""
        if out and _CITATIONS_ONLY.match(text):
            before, space = out[-1]
            out[-1] = (f"{before}{space}{text}", separator)
        else:
            out.append((text, separator))
    return out


def denied_findings_out(
    plan: NotePlanV1,
    sections: dict[str, str],
    keys: Sequence[str],
    gaps: list[CoverageGap],
) -> None:
    """The guard on each sentence of ``keys``, in place; a part it takes out raises a gap with its words."""
    lines = transcript_lines(plan)
    if not lines:
        return
    polarity = TranscriptPolarity(lines)
    for key in keys:
        body = sections.get(key, "")
        if not body.strip():
            continue
        title = plan.heading_title(key)
        rendered: list[str] = []
        changed = False
        for line in body.split("\n"):
            if not line.strip():
                rendered.append(line)
                continue
            kept: list[str] = []
            for sentence, separator in _sentences_of(line):
                if not sentence.strip():
                    kept.append(sentence + separator)
                    continue
                reviewed = reviewed_sentence(sentence, title, polarity)
                for detail in reviewed.details:
                    gaps.append(CoverageGap(kind="ungrounded", section_key=key, detail=detail))
                changed = changed or reviewed.text != sentence
                if reviewed.text is not None:
                    kept.append(reviewed.text + separator)
            if kept:
                rendered.append("".join(kept).rstrip())
        if changed:
            sections[key] = "\n".join(rendered).strip() or _NOT_DISCUSSED
