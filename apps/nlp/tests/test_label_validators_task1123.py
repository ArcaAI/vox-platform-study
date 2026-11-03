"""TASK-1123 AC-7, AC-9 — the config-driven label validator, and the assertion-computed marker.

Test both directions: what the validator must remove and what it must keep. Every label, cue and
result word below is supplied the way the row supplies it; the code holds none of them.
"""

from __future__ import annotations

import uuid
from contextlib import asynccontextmanager
from typing import Any

import pytest

from nlp.schemas.classification import TokenClassificationRequest, TokenClassificationResponse
from nlp.schemas.clinical_taxonomy import ClinicalTaxonomy
from nlp.schemas.common import Entity, TextPosition
from nlp.services.label_validator import apply_label_validators
from nlp.services.ner_windowing import classify_tokens_windowed

_RULES = {
    "labelValidators": {
        "LAB_VALUE": {
            "acceptDigits": True,
            "resultWords": ["normal", "negative"],
            "cues": ["sugar", "platelets"],
            "cueWindowChars": 30,
        }
    }
}


def _entity(text: str, full: str, label: str = "LAB_VALUE") -> Entity:
    start = full.index(text)
    return Entity(
        id=str(uuid.uuid4()),
        text=text,
        normalized_text=text.lower(),
        entity_type=label,
        confidence=0.5,
        position=TextPosition(start=start, end=start + len(text)),
    )


def _response(entities: list[Entity]) -> TokenClassificationResponse:
    return TokenClassificationResponse(
        entities=entities, model_version="m", inference_ms=1, device="cpu"
    )


def _run(full: str, spans: list[str], rules: dict | None = _RULES) -> TokenClassificationResponse:
    taxonomy = ClinicalTaxonomy.model_validate(rules) if rules else None
    return apply_label_validators(full, _response([_entity(s, full) for s in spans]), taxonomy)


@pytest.mark.parametrize(
    ("full", "span"),
    [
        ("Patient: Not too good, doctor.", "Not"),
        ("Patient: Not too good, doctor.", "good"),
        ("Patient: The pain is about six.", "six"),
        ("Patient: I smoke ten a day.", "ten"),
    ],
)
def test_ac7_a_span_with_no_digit_result_word_or_cue_is_not_lab_value(full, span):
    result = _run(full, [span])
    assert result.entities == []
    assert [e.text for e in result.rejected_entities] == [span]


@pytest.mark.parametrize(
    ("full", "span"),
    [
        ("Sugar was 160.", "160"),
        ("The report was normal.", "normal"),
        ("Home sugar was one sixty.", "one sixty"),
        ("Platelets are forty thousand.", "forty thousand"),
    ],
)
def test_ac7_what_it_must_keep(full, span):
    result = _run(full, [span])
    assert [e.text for e in result.entities] == [span]
    assert result.rejected_entities == []


def test_ac7_the_cue_must_be_near_the_span():
    full = "Sugar is fine. " + ("x" * 60) + " The pain is six."
    assert _run(full, ["six"]).entities == []


def test_ac7_reject_rules_remove_a_vital_mislabelled_as_a_lab():
    rules = {
        "labelValidators": {
            "LAB_VALUE": {
                "acceptDigits": True,
                "rejectTerms": ["kilo"],
                "rejectCues": ["bp"],
                "cueWindowChars": 10,
            }
        }
    }
    assert _run("Now 78 kilo.", ["78 kilo"], rules).entities == []
    assert _run("BP 150 today.", ["150"], rules).entities == []
    assert [e.text for e in _run("HbA1c 8.1 now.", ["8.1"], rules).entities] == ["8.1"]


def test_ac7_a_label_without_a_rule_is_untouched():
    full = "Not too good."
    entity = _entity("Not", full, label="SIGN_SYMPTOM")
    taxonomy = ClinicalTaxonomy.model_validate(_RULES)
    result = apply_label_validators(full, _response([entity]), taxonomy)
    assert result.entities == [entity]


@pytest.mark.parametrize("rules", [None, {}, {"labelValidators": {}}])
def test_ac9_no_rules_returns_the_same_response(rules):
    full = "Not too good."
    response = _response([_entity("Not", full)])
    taxonomy = ClinicalTaxonomy.model_validate(rules) if rules is not None else None
    assert apply_label_validators(full, response, taxonomy) is response


class _Service:
    def __init__(self, computed: list[bool]) -> None:
        self._computed = iter(computed)

    async def process(self, request: TokenClassificationRequest) -> TokenClassificationResponse:
        return TokenClassificationResponse(
            entities=[],
            model_version="m",
            inference_ms=1,
            device="cpu",
            assertion_computed=next(self._computed),
        )


class _Bound:
    async def __aenter__(self) -> None:
        return None

    async def __aexit__(self, *_exc: object) -> None:
        return None


@pytest.mark.asyncio
@pytest.mark.parametrize(("computed", "expected"), [([True, True], True), ([True, False], False)])
async def test_od3_windowed_answer_is_computed_only_when_every_window_was(
    monkeypatch, computed, expected
):
    monkeypatch.setattr("nlp.services.ner_windowing.resolve_ner_window", lambda: (10, 0))
    monkeypatch.setattr(
        "nlp.services.ner_windowing.plan_ner_windows", lambda *_a: [(0, 5), (5, 10)]
    )
    request = TokenClassificationRequest(text="0123456789")
    result = await classify_tokens_windowed(_Service(computed), request, _Bound())
    assert result.assertion_computed is expected


@pytest.mark.asyncio
async def test_od3_process_marks_whether_the_assertion_pass_ran():
    from nlp.core.config import TokenClassificationConfig
    from nlp.services.token_classifier import TransformerTokenClassifier

    classifier = TransformerTokenClassifier(
        configs=TokenClassificationConfig(model_name="test-org/ner", tokenizer_name="test-org/ner")
    )
    classifier.is_initialized = True
    classifier.pipeline = lambda _text, aggregation_strategy=None: [
        {"entity_group": "SIGN_SYMPTOM", "word": "fever", "score": 0.9, "start": 3, "end": 8}
    ]

    async def ran(taxonomy: dict | None) -> bool:
        parsed = ClinicalTaxonomy.model_validate(taxonomy) if taxonomy is not None else None
        request = TokenClassificationRequest(text="No fever", clinical_taxonomy=parsed)
        return (await classifier.process(request)).assertion_computed

    assert await ran(None) is False
    assert await ran({"tokenClassifier": {"assertionEnabled": False}}) is False
    # Enabled with no lexicon labels nothing: claiming "computed" would be the original defect.
    assert await ran({"tokenClassifier": {"assertionEnabled": True}}) is False
    assert (
        await ran(
            {
                "tokenClassifier": {"assertionEnabled": True},
                "assertion": {"triggers": {"ABSENT": ["no"]}},
            }
        )
        is True
    )


class _Runtime:
    async def extract_entities(self, text: str, labels: list[str], threshold: float) -> list[dict]:
        return [{"label": "LAB_VALUE", "start": 0, "end": 3, "score": 0.5, "text": "Not"}]


@pytest.mark.parametrize(("asked", "kept"), [(True, 0), (False, 1)])
def test_ac7_the_route_validates_only_when_the_caller_asks(client, monkeypatch, asked, kept):
    # OD-1: a caller that does not ask (live lane, playground, harness activity) keeps raw spans.
    import nlp.api.v1.rest.classify as route
    from nlp.services.gliner_token_classifier import Gliner2TokenClassifier

    service = Gliner2TokenClassifier(model_name="m/x", runtime=_Runtime())
    service.is_initialized = True

    @asynccontextmanager
    async def pinned(*_a: Any, **_k: Any):
        yield service

    monkeypatch.setattr(route, "pinned_token_classifier", pinned)
    response = client.post(
        "/api/v1/classify/tokens",
        json={
            "text": "Not good",
            "model_name": "m/x",
            "labels": ["LAB_VALUE"],
            "clinical_taxonomy": _RULES,
            "apply_label_validators": asked,
        },
    )
    assert response.status_code == 200
    body = response.json()
    assert len(body["entities"]) == kept
    assert len(body["rejected_entities"]) == 1 - kept
