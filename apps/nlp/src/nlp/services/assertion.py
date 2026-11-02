"""negation / assertion detection.

A deterministic, offline ConText/NegEx-style rule engine that labels each
recognized clinical entity with an :class:`AssertionStatus` describing the
claim its mention makes about the patient (PRESENT / ABSENT / HISTORICAL /
FAMILY / HYPOTHETICAL).

Algorithm (simplified ConText):
  1. Restrict scope to the *sentence* that contains the entity (a trigger in a
     neighbouring sentence must not leak across the boundary).
  2. Scan the sentence text *preceding* the entity for the nearest trigger
     phrase from the CONFIGURED category lexicon (pre-triggers; the dominant
     clinical case — "no chest pain", "history of asthma", "family history of
     MI"). The lexicon is configuration, not code — see below.
  3. Apply a fixed category precedence when several fire, then fall back to
     PRESENT.
  4. A mention inside a question takes its status from the next turn when a
     configured speaker answers it; a question nobody answers takes the
     configured `unanswered` status. Terminators ("No fever but a cough") cut
     the scope of step 2. All of it is configuration on the row.

Model-swap seam
---------------
:class:`AssertionModel` is the abstract seam. ``NegExAssertionClassifier`` is
the deterministic default. A learned model (e.g. a fine-tuned classifier over
the [entity, sentence] pair) can be dropped in by implementing the same
``classify`` contract and wiring it where the default is constructed — no
caller changes required.
"""

from __future__ import annotations

import re
from abc import ABC, abstractmethod
from collections.abc import Iterable, Sequence

from nlp.schemas.clinical_taxonomy import AssertionTaxonomy, QuestionTaxonomy
from nlp.schemas.common import AssertionStatus, Entity

# THE TRIGGER LEXICON IS CONFIGURATION.
#
# It used to be `_TRIGGERS`, four Python tuples of ConText/NegEx phrases. Rule 00
# Principles names a label set / taxonomy as something that is
# never a literal in code, and a negation lexicon is exactly that: it is
# language- and site-specific (a dictation-heavy clinic negates differently from
# a typed-note one), and widening it should never require a redeploy. It now
# lives on `AiModel._metadata.clinicalTaxonomy.assertion.triggers` of the row
# `nlp.ner` selects and arrives per request.
#
# An UNCONFIGURED lexicon labels nothing: every span stays PRESENT, the schema's
# own documented default for an un-triggered mention. That is the fail-safe
# direction — this service never asserts "the patient does NOT have X" on
# evidence it invented.

# When multiple categories match in the pre-context, the first in this order
# wins. ABSENT dominates (a negated finding is absent regardless of tense);
# FAMILY beats HISTORICAL so "family history of ..." is FAMILY, not HISTORICAL.
_PRECEDENCE: tuple[AssertionStatus, ...] = (
    AssertionStatus.ABSENT,
    AssertionStatus.FAMILY,
    AssertionStatus.HYPOTHETICAL,
    AssertionStatus.HISTORICAL,
)


#: Structural sentence ends. Configured terminators add to these; they do not replace them.
_SENTENCE_ENDS = ".;\n"


class AssertionModel(ABC):
    """Model-swap seam for assertion detection (rule engine or learned model)."""

    @abstractmethod
    def classify(self, text: str, entities: Sequence[Entity]) -> list[Entity]:
        """Assign ``entity.assertion`` for each entity, in place; return them."""
        raise NotImplementedError


def _phrase_pattern(phrase: str) -> re.Pattern[str]:
    """A phrase match with word boundaries only on a word-character edge ("?" has none)."""
    left = r"(?<!\w)" if phrase[:1].isalnum() else ""
    right = r"(?!\w)" if phrase[-1:].isalnum() else ""
    return re.compile(left + re.escape(phrase.lower()) + right)


def _status_patterns(
    by_status: dict[str, list[str]],
) -> dict[AssertionStatus, list[re.Pattern[str]]]:
    """Compile a status-keyed phrase table. An unknown key is ignored, like `triggers`."""
    compiled: dict[AssertionStatus, list[re.Pattern[str]]] = {}
    for raw_status, phrases in by_status.items():
        try:
            status = AssertionStatus(raw_status)
        except ValueError:
            continue
        if phrases:
            ordered = sorted(set(phrases), key=len, reverse=True)
            compiled[status] = [_phrase_pattern(p) for p in ordered]
    return compiled


class NegExAssertionClassifier(AssertionModel):
    """Deterministic ConText/NegEx-style assertion classifier (default)."""

    def __init__(
        self,
        triggers: dict[AssertionStatus, tuple[str, ...]] | None = None,
        terminators: Sequence[str] = (),
        post_triggers: dict[str, list[str]] | None = None,
        question: QuestionTaxonomy | None = None,
    ):
        # NO bundled default: an absent lexicon means nothing is triggered.
        self._triggers = triggers or {}
        # Pre-compile a word-boundary regex per phrase, longest-first per category.
        self._compiled: dict[AssertionStatus, list[re.Pattern[str]]] = {}
        for status, phrases in self._triggers.items():
            ordered = sorted(set(phrases), key=len, reverse=True)
            self._compiled[status] = [
                re.compile(r"(?<!\w)" + re.escape(p) + r"(?!\w)") for p in ordered
            ]
        self._terminators = [_phrase_pattern(t) for t in terminators if t]
        self._post = _status_patterns(post_triggers or {})
        self._question = question
        self._answers = _status_patterns(question.answers) if question else {}
        self._answer_speakers = {s.lower() for s in question.answer_speakers} if question else set()
        self._unanswered: AssertionStatus | None = None
        if question and question.unanswered:
            try:
                self._unanswered = AssertionStatus(question.unanswered)
            except ValueError:
                self._unanswered = None

    @classmethod
    def from_taxonomy(cls, taxonomy: AssertionTaxonomy) -> NegExAssertionClassifier:
        """Build a classifier from the gateway-injected `assertion` section.

        An unknown status key is IGNORED rather than rejected, so widening
        `AssertionStatus` later never invalidates a stored taxonomy.
        """
        by_status: dict[AssertionStatus, tuple[str, ...]] = {}
        for raw_status, phrases in taxonomy.triggers.items():
            try:
                status = AssertionStatus(raw_status)
            except ValueError:
                continue
            if phrases:
                by_status[status] = tuple(phrases)
        return cls(by_status, taxonomy.terminators, taxonomy.post_triggers, taxonomy.question)

    def classify(self, text: str, entities: Sequence[Entity]) -> list[Entity]:
        result: list[Entity] = []
        for entity in entities:
            entity.assertion = self._classify_span(
                text or "", entity.position.start, entity.position.end
            )
            result.append(entity)
        return result

    def _classify_span(self, text: str, start: int, end: int) -> AssertionStatus:
        in_question = self._in_question(text, end)
        if in_question:
            answered = self._from_answer(text, start, end)
            if answered is not None:
                return answered
        status = self._from_statement(text, start, end)
        if status is AssertionStatus.PRESENT and in_question and self._unanswered is not None:
            return self._unanswered
        return status

    def _from_statement(self, text: str, start: int, end: int) -> AssertionStatus:
        status = self._from_context(text, start)
        return self._from_post_context(text, end) if status is AssertionStatus.PRESENT else status

    def _from_context(self, text: str, start: int) -> AssertionStatus:
        pre = self._scoped(self._pre_context(text, start).lower())
        if not pre.strip():
            return AssertionStatus.PRESENT
        matched = {status for status in self._compiled if self._matches(status, pre)}
        for status in _PRECEDENCE:
            if status in matched:
                return status
        return AssertionStatus.PRESENT

    def _from_post_context(self, text: str, end: int) -> AssertionStatus:
        """A post-trigger applies only directly after the mention ("Itching no.")."""
        following = text[end:].lstrip(" ,").lower()
        for status in _PRECEDENCE:
            if any(pattern.match(following) for pattern in self._post.get(status, ())):
                return status
        return AssertionStatus.PRESENT

    def _scoped(self, pre: str) -> str:
        """Cut the pre-context at the last configured terminator."""
        cut = 0
        for pattern in self._terminators:
            for hit in pattern.finditer(pre):
                cut = max(cut, hit.end())
        return pre[cut:]

    def _in_question(self, text: str, end: int) -> bool:
        """The sentence holding the mention ends at the question marker."""
        if self._question is None:
            return False
        for char in text[end:]:
            if char == self._question.marker:
                return True
            if char in _SENTENCE_ENDS:
                return False
        return False

    def _from_answer(self, text: str, start: int, end: int) -> AssertionStatus | None:
        """The status the next turn gives this mention, or None if it gives none."""
        line_end = text.find("\n", end)
        if line_end < 0:
            return None
        next_end = text.find("\n", line_end + 1)
        line = text[line_end + 1 : next_end if next_end >= 0 else len(text)]
        speaker, colon, spoken = line.partition(":")
        if not colon or speaker.strip().lower() not in self._answer_speakers:
            return None
        # The answer repeats the mention: what is said about the echo decides.
        mention = text[start:end].strip().lower()
        if mention:
            echo = _phrase_pattern(mention).search(spoken.lower())
            if echo:
                at = line_end + 1 + len(speaker) + 1 + echo.start()
                return self._from_statement(text, at, at + len(mention))
        opening = spoken.strip().lower()
        for status, patterns in self._answers.items():
            if any(pattern.match(opening) for pattern in patterns):
                return status
        return None

    def _matches(self, status: AssertionStatus, pre: str) -> bool:
        return any(pattern.search(pre) for pattern in self._compiled[status])

    @staticmethod
    def _pre_context(text: str, start: int) -> str:
        """The sentence text preceding the entity (scope-bounded)."""
        before = text[:start]
        # Cut at the last sentence terminator so a trigger in the previous
        # sentence does not leak forward.
        boundary = max(before.rfind(ch) for ch in _SENTENCE_ENDS)
        return before[boundary + 1 :] if boundary >= 0 else before


def classify_assertions(
    text: str,
    entities: Iterable[Entity],
    model: AssertionModel | None = None,
) -> list[Entity]:
    """Convenience wrapper: label ``entities`` in ``text`` with the given model
    (defaults to the deterministic NegEx rule engine)."""
    classifier = model or NegExAssertionClassifier()
    return classifier.classify(text, list(entities))
