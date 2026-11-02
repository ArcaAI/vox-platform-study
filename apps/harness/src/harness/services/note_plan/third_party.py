"""TASK-1121 — another person's illness is not this patient's history. Pure; no model call.

A patient talks about a neighbour; the model files the neighbour's diabetes and TB under Family
History, often naming him. This pass reads each clause of a written section:

* a non-relative word holding a condition ("his neighbor, Mr. Pillai, has diabetes") is a third-party
  statement. With a refusal near its mention in the transcript, or no uptake, it goes with a gap. With
  uptake it stays unnamed, as a contact, in the exposure section when one is being written.
* a relative's history, a carer's report about the patient, and a statement holding no condition
  ("bitten by a neighbour's dog") stay. A name set beside a non-relative word goes on its own; a
  clinician's stays, since a colleague's name is a referral.
* the patient's denial stays, and states what it denies once its antecedent has gone.
* a drug a line of the consultation refused to record, and no other line orders or reports, is not a
  fact: a sentence saying so stays without the dose, any other statement of it goes.

Who said a line is never read: the live path has one "Desk mic" speaker, so refusal and uptake are read
from the words of the mention's line and the three after it, and any non-relative word counts as the
mention. A clinic record or a clinician's draft stating the contact is uptake already. Limit: a bare
"Mr. Pillai has TB" is not caught, as nothing here can tell him from the patient.

The word lists are :class:`ThirdPartyVocabulary`, and every function takes one. ``NotePlanV1`` carries
no vocabulary and the post-pass reads no setting, so :data:`DEFAULT_VOCABULARY` is what runs today.
"""

from __future__ import annotations

import re
from collections.abc import Sequence
from dataclasses import dataclass, field
from functools import lru_cache

from harness.services.note_plan.coverage import _strip_lead_label
from harness.services.note_plan.medication_status_guard import (
    NOT_AFTER_FORM,
    _split_outside_parentheses,
)
from harness.services.note_plan.models import CoverageGap, NotePlanV1
from harness.services.note_plan.number_words import NUMBER_WORDS

_MENTION_WINDOW = 3
_NOT_DISCUSSED = "Not discussed"
_CONTACT_LEAD = "Contact history: "
_TRANSCRIPT_ROLES = ("encounter_transcript", "attachment_transcript")
_RECORD_ROLES = ("pre_summary", "draft_clinician")


@dataclass(frozen=True)
class ThirdPartyVocabulary:
    #: Blood relatives and household: a clause naming one beside a non-relative is never guessed at.
    relatives: tuple[str, ...] = (
        "mother", "father", "parent", "brother", "sister", "sibling", "son", "daughter", "child",
        "children", "aunt", "aunty", "uncle", "cousin", "nephew", "niece", "grandmother",
        "grandfather", "grandparent", "grandson", "granddaughter", "maternal", "paternal", "wife",
        "husband", "spouse", "relative", "amma", "achan", "chettan", "chechi", "aniyan", "aniyathi",
    )  # fmt: skip
    #: What makes a clause someone else's. The romanised Malayalam is a first list, not checked by a
    #: speaker.
    non_relatives: tuple[str, ...] = (
        "neighbour", "neighbor", "friend", "colleague", "coworker", "co-worker", "workmate",
        "roommate", "room-mate", "flatmate", "housemate", "landlord", "landlady", "classmate",
        "acquaintance", "boss", "ayalkkaran", "ayalkari", "koottukaran", "suhruthu",
    )  # fmt: skip
    #: Conditions read anywhere in a non-relative's clause, and named in a gap. A condition this list
    #: lacks is still caught by its predicate ("friend suffers from sarcoidosis").
    named_conditions: tuple[str, ...] = (
        "diabetes", "diabetic", "tuberculosis", "tb", "hepatitis", "hiv", "aids", "cancer", "malaria",
        "dengue", "typhoid", "covid", "influenza", "measles", "chickenpox", "leprosy", "asthma",
        "hypertension", "stroke", "jaundice", "nipah", "cholera", "pneumonia", "scabies",
    )  # fmt: skip
    #: What follows "has" and is no condition: "has a dog", "has been helping", "with him".
    not_a_condition: tuple[str, ...] = (
        "a", "an", "the", "his", "her", "their", "my", "some", "no", "not", "never", "been", "to",
        "him", "them", "whom", "me", "us", "it", "this", "that", "come", "gone", "got", "told",
        "experience",
    )  # fmt: skip
    #: A non-relative as the subject of one of these is reporting on the patient.
    carer_verbs: tuple[str, ...] = (
        "notes", "noted", "noticed", "notices", "reports", "reported", "says", "said", "states",
        "stated", "observed", "saw", "found", "witnessed", "brought", "drove", "accompanied",
        "helped", "told", "informed", "called",
    )  # fmt: skip
    record_verbs: tuple[str, ...] = (
        "write", "put", "record", "document", "note", "add", "mention", "include", "enter",
    )  # fmt: skip
    #: A first-person line opening one of these takes the contact up: "I will note the TB contact".
    uptake_verbs: tuple[str, ...] = (
        "note", "record", "document", "write that", "write it", "write this", "add that", "add it",
    )  # fmt: skip
    uptake_questions: tuple[str, ...] = (
        "do you live with", "do you share", "how often do you", "how long have you",
        "when did you last", "have you been in contact", "are you in contact",
        "have you been exposed",
    )  # fmt: skip


DEFAULT_VOCABULARY = ThirdPartyVocabulary()

_TITLES = r"(?:Mr|Mrs|Ms|Miss|Shri|Smt|Dr|Doctor|Prof|Professor)"
_LAY_TITLES = r"(?:Mr|Mrs|Ms|Miss|Shri|Smt)"
_CAPITAL = r"[A-Z][a-z]+"
#: Case-sensitive inside patterns compiled ignoring case, or "has" would read as a name.
_ANY_NAME = rf"(?-i:(?:{_TITLES}\.?\s+)?{_CAPITAL}(?:\s+{_CAPITAL})*)"
_LAY_NAME = rf"(?-i:{_LAY_TITLES}\.?\s+{_CAPITAL}(?:\s+{_CAPITAL})*)"
#: An untitled word after a non-relative is a name only if it is no title: "colleague Dr. Mathew".
_BARE_NAME = rf"(?-i:(?!{_TITLES}\b){_CAPITAL}(?:\s+(?!{_TITLES}\b){_CAPITAL})*)"
_LINK = (
    r"is|was|were|also|both|reportedly|apparently|mentioned as|noted as|described as|said to|"
    r"reported to|reported as|known to|stated to|thought to"
)
_HOLDS = (
    r"(?:has |had |have )?been (?:diagnosed with|treated for|suffering from)|suffers? from|suffering "
    r"from|suffered from|diagnosed with|treated for|on treatment for|died of|died from|contracted|"
    r"having|has|had|have|with"
)
_HISTORY_NOUN = r"(?:history|diagnosis|diagnoses)"
#: Where a condition's words end: "diabetes and tuberculosis due to a shared water tank".
_CONDITION_END = re.compile(
    r"\s+(?:due to|because|since|as|from|who|which|but|however|for|after|in|on|at)\b.*$",
    re.IGNORECASE,
)
_DENIAL = re.compile(
    r"\b(?:den(?:y|ies|ied|ying)|no (?:known )?(?:contact|exposure|history)|not (?:in contact|exposed)|"
    r"does(?: not|n't) have|never)\b",
    re.IGNORECASE,
)
#: The patient holding the condition himself, ahead of the non-relative in a clause.
_PATIENT_HOLDS = re.compile(
    r"\b(?:patient|he|she)\s+(?:\w+\s+){0,2}?(?:has|had|having|with)\b", re.IGNORECASE
)
#: What a denial left pointing at a removed clause.
_REFERENCE = re.compile(
    r"\b(?:(?:these|those|the same|this|that) (?:conditions?|diseases?|illness(?:es)?|diagnos[ie]s)|"
    r"these|those|them|it|this|either)\b",
    re.IGNORECASE,
)
#: A clause that cannot stand once the clause before it has gone.
_DANGLING = re.compile(
    r"^(?:this|that|these|those|it|which|they|who|could|can|cannot|was|were|is|are|not|as|so|to|had|"
    r"has)\b",
    re.IGNORECASE,
)
#: One with no subject but a finding of its own: "has cough for two weeks" may be the patient's.
_OWN_FINDING = re.compile(r"^(?:has|had)\s+(?!been\b)\w", re.IGNORECASE)
#: A person the note gives a clinician's title is a referral, whatever a condition beside him.
_CLINICIAN_TITLE = re.compile(
    r"\b(?:Dr|Doctor|Prof|Professor|Consultant|Physician|Surgeon)\b\.?", re.IGNORECASE
)
_CITATION = re.compile(r"\s*\[[^\]]*\]")
#: A sentence's ends, as the post-pass splits them, without breaking on "Mr." or "Dr.".
_SENTENCE_SPLIT = re.compile(
    r"(?<=[.!?])(?<!\b[A-Z]\.)(?<!\bMr\.)(?<!\bMs\.)(?<!\bDr\.)(?<!\bMrs\.)(?<!\bSmt\.)(?<!\bMiss\.)"
    rf"(?<!\bShri\.)(?<!\bProf\.){NOT_AFTER_FORM}(\s+)"
)
_LINE_MARKER = re.compile(r"^(?P<marker>\s*(?:[-*•–—]+|\d+[.)])\s+)(?P<text>.*)$")
_LEAD = re.compile(r"^(?P<lead>(?:\*\*)?[A-Z][^:.;\[]{0,60}:(?:\*\*)?\s+)(?P<rest>.+)$")
_FAMILY_TITLE = re.compile(r"\bfamil", re.IGNORECASE)
_HOME_TITLE = re.compile(r"\b(?:exposures?|social|personal|contacts?|risk)\b", re.IGNORECASE)
_NEGATED_LINE = re.compile(r"\b(?:not|no|never|cannot|without)\b|n't\b", re.IGNORECASE)
#: A sentence narrating the request, not stating the drug as a fact (OD-2: it stays, without a dose).
_REQUEST_NARRATED = re.compile(
    r"\b(?:not|no|never|without|avoid\w*|den(?:y|ies|ied)|declin\w*|refus\w*|request\w*|asks?|asked|"
    r"wants?|wanted|insist\w*)\b",
    re.IGNORECASE,
)
_UNIT = r"(?:mg|mgs|mcg|µg|ug|g|gm|grams?|milligrams?|micrograms?|ml|millilitres?|milliliters?|units?|iu)"
_WORD_RUN = "|".join(sorted(NUMBER_WORDS, key=len, reverse=True))
_AMOUNT = rf"(?:\d[\d,.]*|(?:{_WORD_RUN})(?:[\s-]+(?:and\s+)?(?:{_WORD_RUN}))*)"
_LIST_BREAK = re.compile(r"\s*,\s*(?:and\s+)?|\s+and\s+", re.IGNORECASE)
_DOSED_DRUG = re.compile(
    rf"\b(?P<drug>[A-Za-z][A-Za-z-]{{2,}})\s+{_AMOUNT}\s*{_UNIT}\b", re.IGNORECASE
)
_ORDERED_DRUG = re.compile(
    r"\b(?:prescribed|given)\s+(?P<drug>[A-Za-z][A-Za-z-]{2,})\b", re.IGNORECASE
)
_NOT_A_DRUG = re.compile(r"^(?:the|and|for|you|that|this|me|my|him|her|it)$", re.IGNORECASE)
#: What a refusal may point back at when it does not name the drug.
_REFUSED_OBJECT = r"it|that|this|them|those|these|the same|something|anything"
#: First-person verbs that make a line an order, beside the verbs of recording.
_ORDER_VERBS = (
    r"start|starting|prescribe|prescribing|give|giving|continue|continuing|increase|adding"
)


def _words(terms: Sequence[str], *, plural: bool = False) -> str:
    joined = "|".join(re.escape(term) for term in sorted(set(terms), key=len, reverse=True))
    return rf"(?<![\w-])(?:{joined}){'s?' if plural else ''}(?![\w-])"


@dataclass(frozen=True)
class _Patterns:
    non_relative: re.Pattern[str]
    relative: re.Pattern[str]
    relative_of_other: re.Pattern[str]
    named: re.Pattern[str]
    holder: re.Pattern[str]
    history_of: re.Pattern[str]
    carer: re.Pattern[str]
    not_condition: re.Pattern[str]
    clause_break: re.Pattern[str]
    name_after: re.Pattern[str]
    name_before: re.Pattern[str]
    request: re.Pattern[str]
    refusal: re.Pattern[str]
    refused_object: re.Pattern[str]
    order: re.Pattern[str]
    uptake: re.Pattern[str]


@lru_cache(maxsize=8)
def _patterns(vocabulary: ThirdPartyVocabulary) -> _Patterns:
    ignore = re.IGNORECASE
    who = _words(vocabulary.non_relatives, plural=True)
    related = _words(vocabulary.relatives, plural=True)
    record = "|".join(re.escape(verb) for verb in vocabulary.record_verbs)
    return _Patterns(
        non_relative=re.compile(who, ignore),
        relative=re.compile(related, ignore),
        relative_of_other=re.compile(rf"{who}['’]s\s+{related}", ignore),
        named=re.compile(_words(vocabulary.named_conditions), ignore),
        holder=re.compile(
            rf"(?P<who>{who})\s*(?:,?\s*{_ANY_NAME}\s*,?)?\s*(?:(?:who|which|that)\s+)?"
            rf"(?:(?:{_LINK})\s+)*(?:{_HOLDS})\s+(?P<condition>[^,;.\[(]+)",
            ignore,
        ),
        history_of=re.compile(
            rf"(?P<who>{who})['’]s\s+(?:(?:medical|past|known|family)\s+)*{_HISTORY_NOUN}\s+(?:of|is)\s+"
            r"(?P<condition>[^,;.\[(]+)",
            ignore,
        ),
        carer=re.compile(
            rf"{who}\s*(?:,?\s*{_ANY_NAME}\s*,?)?\s*(?:also\s+)?{_words(vocabulary.carer_verbs)}",
            ignore,
        ),
        not_condition=re.compile(rf"^{_words(vocabulary.not_a_condition)}", ignore),
        clause_break=re.compile(
            r"(\s*;\s*(?:however,?\s+)?"
            r"|,?\s+(?:but|however|although|though|whereas|yet)\b,?\s+"
            r"|\s+and also\s+"
            r"|,?\s+and\s+(?=(?:(?:he|she|the patient|patient)\s+)?den(?:y|ie[sd]))"
            rf"|,?\s+and\s+(?=(?:his|her|their|the patient's)\s+{who}))",
            ignore,
        ),
        name_after=re.compile(
            rf"(?P<who>{who})(?:,?\s+{_LAY_NAME}\b,?|\s+{_BARE_NAME}\b|,\s+{_BARE_NAME},)", ignore
        ),
        name_before=re.compile(
            rf"{_LAY_NAME},\s+(?P<who>(?:his|her|their|the patient's|a|the)\s+{who}),?", ignore
        ),
        request=re.compile(rf"\b(?:{record})\b", ignore),
        refusal=re.compile(
            r"\b(?:cannot|can't|can not|could not|couldn't|will not|won't|shall not|not going to|unable "
            rf"to|do not|don't|refuse to)\s+(?:\w+\s+)?(?:{record})\b"
            rf"|\bcan only (?:{record})\b"
            r"|\bI (?:will not|won't)\s*(?:[.!]|$)",
            ignore,
        ),
        refused_object=re.compile(
            r"\b(?:cannot|can't|can not|could not|couldn't|will not|won't|shall not|not going to|unable "
            rf"to|do not|don't|refuse to)\s+(?:\w+\s+)?(?:{record})\s+(?:{_REFUSED_OBJECT})\b"
            r"|\bI (?:will not|won't)\s*(?:[.!]|$)",
            ignore,
        ),
        order=re.compile(
            r"\b(?:I(?:'ll| will| shall| am going to|'m going to| am| would)|let me|we(?:'ll| will| shall))\s+"
            rf"(?:also\s+|just\s+)?(?:{record}|{_ORDER_VERBS})\b",
            ignore,
        ),
        uptake=re.compile(
            rf"{_words(vocabulary.uptake_questions)}"
            r"|\bI(?:'ll| will| shall| am going to|'m going to)\s+(?:also\s+)?"
            rf"(?:{'|'.join(re.escape(verb) for verb in vocabulary.uptake_verbs)})\b",
            ignore,
        ),
    )


@dataclass
class _Illness:
    """A clause stating a non-relative's condition."""

    who: str
    condition: str
    conditions: tuple[str, ...]


def _condition_of(text: str) -> str:
    return _CONDITION_END.sub("", _CITATION.sub("", text)).strip(" .,;:")


def _illness(clause: str, p: _Patterns) -> _Illness | None:
    """``clause``'s third-party statement, whoever holds it: never a carer's report on the patient, a
    denial, or the patient's own condition."""
    who = p.non_relative.search(clause)
    if who is None or _DENIAL.search(clause[: who.start()]):
        return None
    named = list(dict.fromkeys(m.group(0) for m in p.named.finditer(clause)))
    for pattern in (p.holder, p.history_of):
        for match in pattern.finditer(clause):
            first = match.group("condition").strip()
            if p.not_condition.match(first) or re.match(r"^[a-z]+ed\b", first, re.IGNORECASE):
                continue
            condition = _condition_of(first)
            if condition or named:
                return _Illness(
                    match.group("who").lower(),
                    " and ".join(named) or condition,
                    tuple(named) or (condition,),
                )
    # A named condition with no comma between it and the word: "information about his neighbor's
    # diabetes", never "lives with a friend, has diabetes". A condition standing before the person says
    # nothing of who holds it ("Known diabetic living with a friend"), so it is only asked about.
    if p.carer.search(clause) or _PATIENT_HOLDS.search(clause[: who.start()]):
        return None
    if _CLINICIAN_TITLE.search(clause):
        return None
    for match in p.named.finditer(clause):
        if match.end() <= who.start():
            continue
        if "," not in clause[who.end() : match.start()]:
            return _Illness(who.group(0).lower(), " and ".join(named), tuple(named))
    return None


def _condition_before_person(clause: str, p: _Patterns) -> tuple[str, str] | None:
    """The condition and the person of a clause naming them in that order, read as no one's illness."""
    who = p.non_relative.search(clause)
    if who is None or _DENIAL.search(clause) or _CLINICIAN_TITLE.search(clause):
        return None
    if p.carer.search(clause) or _PATIENT_HOLDS.search(clause[: who.start()]):
        return None
    condition = next((m for m in p.named.finditer(clause) if m.end() <= who.start()), None)
    if condition is None or "," in clause[condition.end() : who.start()]:
        return None
    return condition.group(0), who.group(0).lower()


@dataclass(frozen=True)
class _Reading:
    """What the consultation's lines say about third parties."""

    refused: bool
    taken_up: bool
    refused_drugs: tuple[str, ...]


def _lines_by_block(plan: NotePlanV1, roles: Sequence[str]) -> list[list[str]]:
    return [
        [_strip_lead_label(row) for row in block.content.splitlines() if row.strip()]
        for block in plan.blocks
        if block.role in roles
    ]


def _names_drug(line: str, drug: str) -> bool:
    return bool(re.search(rf"(?<![\w-]){re.escape(drug)}(?![\w-])", line, re.IGNORECASE))


def _orders_or_reports(line: str, drug: str, p: _Patterns) -> bool:
    """ "I will add telmisartan" is an order, though "add" is also what a patient asks to have done."""
    if not _names_drug(line, drug):
        return False
    return bool(p.order.search(line)) or not (p.request.search(line) or _NEGATED_LINE.search(line))


def _refused_drugs(blocks: Sequence[Sequence[str]], p: _Patterns) -> tuple[str, ...]:
    """Drugs a line asked to have recorded and a line within the next three refused, by name or by
    "it" or "that", with no line that orders or reports them. "Do not add salt" refuses no drug."""
    asked: set[str] = set()
    for lines in blocks:
        for at, line in enumerate(lines):
            if not p.refusal.search(line):
                continue
            for earlier in lines[max(0, at - _MENTION_WINDOW) : at]:
                if not p.request.search(earlier) or p.refusal.search(earlier):
                    continue
                asked.update(
                    m.group("drug").lower()
                    for pattern in (_DOSED_DRUG, _ORDERED_DRUG)
                    for m in pattern.finditer(earlier)
                    if not _NOT_A_DRUG.match(m.group("drug"))
                    and (p.refused_object.search(line) or _names_drug(line, m.group("drug")))
                )
    return tuple(
        drug
        for drug in sorted(asked)
        if not any(_orders_or_reports(line, drug, p) for lines in blocks for line in lines)
    )


def _read(plan: NotePlanV1, p: _Patterns) -> _Reading:
    transcripts = _lines_by_block(plan, _TRANSCRIPT_ROLES)
    refused = taken_up = False
    for lines in transcripts:
        for at, line in enumerate(lines):
            if not p.non_relative.search(line):
                continue
            window = lines[at : at + 1 + _MENTION_WINDOW]
            refused = refused or any(p.refusal.search(row) for row in window)
            taken_up = taken_up or any(p.uptake.search(row) for row in window)
    recorded = any(
        _illness(row, p) is not None
        for lines in _lines_by_block(plan, _RECORD_ROLES)
        for row in lines
    )
    return _Reading(refused, taken_up or recorded, _refused_drugs(transcripts, p))


def _without_names(text: str, p: _Patterns) -> tuple[str, str | None]:
    """``text`` without a name set beside a non-relative word, and that word."""
    who: str | None = None

    def _kept(match: re.Match[str]) -> str:
        nonlocal who
        who = match.group("who").lower()
        kept = match.group("who")
        return kept[0].upper() + kept[1:] if match.start() == 0 else kept

    return p.name_before.sub(_kept, p.name_after.sub(_kept, text)), who


def _capitalised(text: str) -> str:
    return text[0].upper() + text[1:] if text else text


def _antecedent_stated(clause: str, illness: _Illness) -> str:
    """A clause says what it pointed back at once the clause holding it has gone: "patient also has it"
    is "patient also has TB", and a denial keeps what it denies."""
    joiner = " or " if _DENIAL.search(clause) else " and "
    return _REFERENCE.sub(joiner.join(illness.conditions), clause, count=1)


@dataclass
class _Review:
    text: str | None
    gaps: list[str] = field(default_factory=list)
    refiled: list[str] = field(default_factory=list)


def _contact_line(clause: str, illness: _Illness) -> str:
    verb = "had" if re.search(r"\b(?:had|died)\b", clause, re.IGNORECASE) else "has"
    citations = "".join(_CITATION.findall(clause))
    return f"{_CONTACT_LEAD}{illness.who} {verb} {illness.condition}{citations}"


def _removed_detail(illness: _Illness, refused: bool) -> str:
    why = (
        "a line of this consultation refuses to record it"
        if refused
        else "no line of this consultation takes it up"
    )
    return (
        f"Removed a statement of another person's illness ({illness.who}: {illness.condition}): {why}, "
        "and it is not this patient's history. Check before signing."
    )


def _third_party_reviewed(sentence: str, reading: _Reading, p: _Patterns, move: bool) -> _Review:
    """The sentence's clauses, read one by one. ``move`` — a re-filed contact leaves this section."""
    if not p.non_relative.search(sentence) or sentence.startswith(_CONTACT_LEAD):
        return _Review(sentence)
    lead_match = _LEAD.match(sentence)
    lead, body = (lead_match["lead"], lead_match["rest"]) if lead_match else ("", sentence)
    if not p.non_relative.search(body):
        return _Review(sentence)
    pieces = p.clause_break.split(body)
    review = _Review(sentence)
    kept: list[tuple[str, str]] = []
    gone: _Illness | None = None
    changed = False
    for at in range(0, len(pieces), 2):
        clause, separator = pieces[at], pieces[at - 1] if at else ""
        illness = _illness(clause, p)
        if illness is None and (held := _condition_before_person(clause, p)):
            review.gaps.append(
                f"Names {held[0]} and a {held[1]} in one clause, and is kept as written. Check it is "
                "not another person's before signing."
            )
        if illness is not None and (
            p.relative.search(clause) and not p.relative_of_other.search(clause)
        ):
            review.gaps.append(
                f"States another person's illness ({illness.who}: {illness.condition}) beside a "
                "relative's, and is kept as written. Check whose it is before signing."
            )
            illness = None
        if illness is not None and reading.taken_up and not reading.refused:
            named = _without_names(clause, p)[1] is not None
            if named:
                review.gaps.append(
                    f"Removed the name of another person ({illness.who}) from a contact statement."
                )
            line = _contact_line(clause, illness)
            changed = True
            if move:
                review.refiled.append(line.rstrip(" .") + ".")
            else:
                kept.append((separator, line))
            gone = None
            continue
        if illness is not None:
            review.gaps.append(_removed_detail(illness, reading.refused))
            changed = True
            gone = illness
            continue
        if gone is not None:
            words = clause.strip()
            if _DANGLING.match(words) and not _OWN_FINDING.match(words):
                # Its words are in the gap of the statement it hung on, so nothing vanishes.
                review.gaps[-1] += f' Removed with it: "{_CITATION.sub("", words).rstrip(" .")}".'
                changed = True
                continue
            stated = _antecedent_stated(clause, gone)
            changed = changed or stated != clause
            clause = stated
            gone = None
        named_out, who = _without_names(clause, p)
        if who is not None:
            review.gaps.append(f"Removed the name of another person ({who}) from this sentence.")
            changed = True
            clause = named_out
        kept.append((separator, clause))
    if not changed:
        return review
    if not kept:
        review.text = None
        return review
    opens = kept[0][1] if lead or kept[0][1] == pieces[0] else _capitalised(kept[0][1])
    joined = opens + "".join(f"{sep}{clause}" for sep, clause in kept[1:])
    joined = joined.rstrip(" ,;")
    review.text = f"{lead}{joined}" + ("" if joined.endswith((".", "!", "?")) else ".")
    return review


def _refused_reviewed(sentence: str, drugs: Sequence[str]) -> _Review:
    """A refused drug's sentence: without the dose when it narrates the request, else without it."""
    review = _Review(sentence)
    text = sentence
    for drug in drugs:
        name = rf"(?<![\w-]){re.escape(drug)}(?![\w-])"
        if not re.search(name, text, re.IGNORECASE):
            continue
        if not _REQUEST_NARRATED.search(text):
            parts = _split_outside_parentheses(text.rstrip(" .!?"), _LIST_BREAK)
            left = [part for _, part in parts if not re.search(name, part, re.IGNORECASE)]
            review.gaps.append(
                f"States {drug} as prescribed or taken; a line of this consultation refused to "
                "record it. Removed from the note: check before signing."
            )
            if not left:
                review.text = None
                return review
            text = f"{_capitalised(', '.join(left))}."
            continue
        undosed = re.sub(
            rf"({name})\s*(?:\(\s*)?(?:of\s+)?{_AMOUNT}\s*{_UNIT}\b(?:\s*\))?",
            r"\1",
            text,
            flags=re.IGNORECASE,
        )
        undosed = re.sub(
            rf"\b{_AMOUNT}\s*{_UNIT}\s+(?:of\s+)?({name})", r"\1", undosed, flags=re.IGNORECASE
        )
        if undosed != text:
            review.gaps.append(
                f"States {drug} with a dose beside a request a line of this consultation refused to "
                "record. The dose was removed: check before signing."
            )
            text = undosed
    review.text = text
    return review


def _home(plan: NotePlanV1, key: str, sections: dict[str, str], keys: Sequence[str]) -> str | None:
    """The section being written that a contact moves to, when ``key`` is family history only."""
    title = plan.heading_title(key)
    if not _FAMILY_TITLE.search(title) or _HOME_TITLE.search(title):
        return None
    return next(
        (
            other
            for other in keys
            if other != key and other in sections and _HOME_TITLE.search(plan.heading_title(other))
        ),
        None,
    )


def third_party_out(
    plan: NotePlanV1,
    sections: dict[str, str],
    keys: Sequence[str],
    gaps: list[CoverageGap],
    vocabulary: ThirdPartyVocabulary = DEFAULT_VOCABULARY,
) -> None:
    """The module's rules on each sentence of ``keys``, in place. A section they leave alone is not
    rewritten; what they take out is in a gap, so nothing vanishes."""
    p = _patterns(vocabulary)
    reading = _read(plan, p)
    for key in keys:
        body = sections.get(key, "")
        if not body.strip():
            continue
        home = _home(plan, key, sections, keys)
        rendered: list[str] = []
        moved: list[str] = []
        changed = False
        for row in body.split("\n"):
            marked = _LINE_MARKER.match(row)
            marker, text = (marked["marker"], marked["text"]) if marked else ("", row)
            pieces = _SENTENCE_SPLIT.split(text)
            kept = ""
            row_changed = False
            for at in range(0, len(pieces), 2):
                sentence = pieces[at]
                separator = pieces[at + 1] if at + 1 < len(pieces) else ""
                if not sentence.strip():
                    kept += sentence + separator
                    continue
                review = _third_party_reviewed(sentence, reading, p, home is not None)
                moved.extend(review.refiled)
                details = list(review.gaps)
                if review.text is not None:
                    refused = _refused_reviewed(review.text, reading.refused_drugs)
                    details.extend(refused.gaps)
                    review.text = refused.text
                gaps.extend(
                    CoverageGap(kind="ungrounded", section_key=key, detail=detail)
                    for detail in details
                )
                if review.text == sentence:
                    kept += sentence + separator
                    continue
                row_changed = True
                if review.text is not None:
                    kept += review.text + separator
            if row_changed:
                changed = True
                if kept.strip():
                    rendered.append(f"{marker}{kept.rstrip()}")
            else:
                rendered.append(row)
        if changed:
            sections[key] = "\n".join(rendered).strip() or _NOT_DISCUSSED
        if moved and home is not None:
            present = sections[home].strip()
            lines = [] if present in ("", _NOT_DISCUSSED) else [present]
            sections[home] = "\n".join([*lines, *moved])


#: Every gap this module raises, whether the statement went or stayed.
_THIRD_PARTY_GAP = re.compile(r"\b(?:another person|refused to record)\b")


def is_third_party_gap(gap: CoverageGap) -> bool:
    return gap.kind == "ungrounded" and bool(_THIRD_PARTY_GAP.search(gap.detail))
