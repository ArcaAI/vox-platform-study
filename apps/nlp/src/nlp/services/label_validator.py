"""Config-driven label validation for NER spans.

The checkpoint labels words such as "Not", "good" and pain scores as LAB_VALUE. A
label's rule lives on `AiModel._metadata.clinicalTaxonomy.labelValidators`; this
module holds no label, cue or word of its own, and an absent rule validates
nothing. A rejected span is moved to `rejected_entities`, never dropped unseen.
"""

from __future__ import annotations

import re
from collections.abc import Iterable

from nlp.schemas.classification import TokenClassificationResponse
from nlp.schemas.clinical_taxonomy import ClinicalTaxonomy, LabelValidatorRule
from nlp.schemas.common import Entity


def _holds_word(haystack: str, words: Iterable[str]) -> bool:
    return any(re.search(r"(?<!\w)" + re.escape(w.lower()) + r"(?!\w)", haystack) for w in words)


def _keeps(text: str, entity: Entity, rule: LabelValidatorRule) -> bool:
    span = text[entity.position.start : entity.position.end].lower()
    window = rule.cue_window_chars
    near = (
        text[max(0, entity.position.start - window) : entity.position.start]
        + " "
        + text[entity.position.end : entity.position.end + window]
    ).lower()
    if span.strip() in {term.lower() for term in rule.reject_spans}:
        return False
    if _holds_word(span, rule.reject_terms) or _holds_word(near, rule.reject_cues):
        return False
    has_keep_criteria = rule.accept_digits or rule.result_words or rule.cues
    if not has_keep_criteria:
        return True
    return (
        (rule.accept_digits and any(ch.isdigit() for ch in span))
        or _holds_word(span, rule.result_words)
        or _holds_word(near, rule.cues)
    )


def apply_label_validators(
    text: str,
    response: TokenClassificationResponse,
    taxonomy: ClinicalTaxonomy | None,
) -> TokenClassificationResponse:
    """`response` with each failing span moved to `rejected_entities`; the same object if no rule."""
    rules = taxonomy.label_validators if taxonomy is not None else {}
    if not rules:
        return response
    kept: list[Entity] = []
    rejected: list[Entity] = []
    for entity in response.entities:
        rule = rules.get(entity.entity_type)
        (kept if rule is None or _keeps(text, entity, rule) else rejected).append(entity)
    return response.model_copy(update={"entities": kept, "rejected_entities": rejected})
