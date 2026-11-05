"""TASK-1150 — the structured PII rule layer, and the per-check flag floors.

Rules: `piiStructuredRules` on the `guardrail.pii` row adds what a rule finds to the model's
spans on the two masking paths. Absent changes nothing. A rule set that cannot run fails closed.

Floors: `cls_threshold` cannot lower `prompt_safety` / `response_safety` (gliner2 ignores it on a
single-label task) or clear a non-benign top label on `*_toxicity` (the argmax fallback), so a
per-check floor decides. Absent changes nothing, and a label with no score is never removed.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import HTTPException

from guardrail.api.endpoints.redact import RedactRequest, redact_text
from guardrail.api.endpoints.screen import InboundScreenRequest, screen_inbound
from guardrail.core.policy import OPERATIONAL_KEYS, GuardrailPolicy, policy_key_catalogue
from guardrail.services.external_nlp_client import ClassifiedTasks
from guardrail.services.pii_extraction import (
    DocumentSpan,
    with_rule_region_spans,
    with_rule_spans,
)
from guardrail.services.pii_structured import (
    MAX_PATTERN_CHARS,
    MAX_RULES,
    PiiStructuredRulesError,
    compile_rules,
    find_matches,
)
from guardrail.services.safety_analyzer import SafetyAnalyzer, SafetyPolicy
from guardrail.services.screening import Screener
from guardrail.services.windowing import RegionSpan

TENANT = "11111111-1111-1111-1111-111111111111"
SYSTEM = "00000000-0000-0000-0000-000000000000"
PROPOSED = Path(__file__).parent / "contracts" / "pii-structured-rules.json"
PHONE_RULE = {"id": "phone", "label": "phone_number", "pattern": r"\b9\d{9}\b"}
RULES = {"rules": [PHONE_RULE]}
BROKEN = {"rules": [{"id": "bad", "label": "x", "pattern": "("}]}


def _proposed() -> Any:
    return compile_rules(json.loads(PROPOSED.read_text("utf-8"))["value"])


def _found(text: str) -> set[tuple[str, str]]:
    return {(m.label, text[m.start : m.end]) for m in find_matches(_proposed(), text)}


# ── compiling a declared rule set ───────────────────────────────────────────


def test_an_absent_value_is_no_opinion() -> None:
    assert compile_rules(None) == ()


def test_an_explicit_empty_rule_set_is_allowed() -> None:
    assert compile_rules({"rules": []}) == ()


@pytest.mark.parametrize(
    "value",
    [
        [],
        "x",
        {},
        {"rules": "x"},
        {"rules": ["x"]},
        {"rules": [{"label": "x", "pattern": "a"}]},
        {"rules": [{"id": "a", "pattern": "a"}]},
        {"rules": [{"id": "a", "label": "x"}]},
        {"rules": [{"id": "a", "label": "x", "pattern": "a" * (MAX_PATTERN_CHARS + 1)}]},
        {"rules": [{"id": "a", "label": "x", "pattern": "a", "group": 1}]},
        {"rules": [{"id": "a", "label": "x", "pattern": "a", "group": True}]},
        {"rules": [{"id": "a", "label": "x", "pattern": "a", "check": "luhn"}]},
        {"rules": [PHONE_RULE] * (MAX_RULES + 1)},
        BROKEN,
    ],
)
def test_a_rule_set_that_cannot_run_raises(value: Any) -> None:
    with pytest.raises(PiiStructuredRulesError):
        compile_rules(value)


def test_the_error_names_the_rule_and_never_any_text() -> None:
    with pytest.raises(PiiStructuredRulesError, match="'bad'"):
        compile_rules(BROKEN)


# ── the proposed value ──────────────────────────────────────────────────────


def test_the_proposed_rules_compile_with_unique_ids() -> None:
    rules = _proposed()
    assert len({rule.rule_id for rule in rules}) == len(rules)


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("Call 98765 43210 today", ("phone_number", "98765 43210")),
        ("write to asha.k@example.org", ("email", "asha.k@example.org")),
        ("MRN: AB-20418 on file", ("medical_record_number", "AB-20418")),
        ("seen on 12/03/2024", ("sensitive_date", "12/03/2024")),
        ("PAN ABCDE1234F", ("tax_id", "ABCDE1234F")),
    ],
)
def test_the_proposed_rules_find_structured_identifiers(
    text: str, expected: tuple[str, str]
) -> None:
    assert expected in _found(text)


def test_an_aadhaar_needs_a_valid_checksum() -> None:
    assert ("national_id_number", "2341 2341 2346") in _found("Aadhaar 2341 2341 2346")
    assert not any(label == "national_id_number" for label, _ in _found("id 2341 2341 2347"))


@pytest.mark.parametrize(
    "text",
    [
        "BP 120/80, pulse 72, SpO2 98%",
        "metformin 500 mg twice daily for 3 months",
        "since 2019, HbA1c 7.2",
    ],
)
def test_the_proposed_rules_leave_clinical_text_alone(text: str) -> None:
    assert _found(text) == set()


def test_a_keyword_anchored_rule_masks_the_value_not_the_keyword() -> None:
    rules = compile_rules(
        {"rules": [{"id": "m", "label": "mrn", "pattern": r"MRN (\d+)", "group": 1}]}
    )
    (match,) = find_matches(rules, "MRN 123456")
    assert (match.start, match.end) == (4, 10)


def test_intersecting_rule_hits_resolve_to_the_longest() -> None:
    rules = compile_rules(
        {
            "rules": [
                {"id": "short", "label": "short", "pattern": r"\d{3}"},
                {"id": "long", "label": "long", "pattern": r"\d{3}-\d{3}"},
            ]
        }
    )
    assert [m.label for m in find_matches(rules, "123-456")] == ["long"]


# ── merging with the model's spans ──────────────────────────────────────────


def test_no_rules_returns_the_model_spans_untouched() -> None:
    spans = [DocumentSpan("person", 0, 4, 0.9)]
    assert with_rule_spans((), "John", spans) is spans


def test_a_rule_adds_what_the_model_missed() -> None:
    text = "John, 9876543210"
    spans = with_rule_spans(compile_rules(RULES), text, [DocumentSpan("person", 0, 4, 0.9)])
    assert [(s.label, text[s.start : s.end]) for s in spans] == [
        ("person", "John"),
        ("phone_number", "9876543210"),
    ]


def test_a_match_inside_a_wider_model_span_keeps_the_wide_span() -> None:
    """Replacing the wide span with the rule's would unmask the street around the number."""
    text = "12 MG Road 9876543210 Kochi"
    wide = DocumentSpan("address", 0, len(text), 0.7)
    assert with_rule_spans(compile_rules(RULES), text, [wide]) == [wide]


def test_a_model_span_that_clipped_an_identifier_grows_to_the_whole_of_it() -> None:
    text = "tel 9876543210"
    clipped = DocumentSpan("phone_number", 4, 9, 0.6)
    (span,) = with_rule_spans(compile_rules(RULES), text, [clipped])
    assert text[span.start : span.end] == "9876543210"
    assert span.score == 1.0


def test_a_partial_overlap_covers_both_sources() -> None:
    text = "Kochi 9876543210"
    partial = DocumentSpan("address", 0, 9, 0.6)
    (span,) = with_rule_spans(compile_rules(RULES), text, [partial])
    assert (span.start, span.end) == (0, len(text))


def test_rule_spans_stay_in_their_own_region() -> None:
    regions: list[tuple[str | None, str]] = [("a", "9876543210"), ("b", "no number, John")]
    john = RegionSpan("b", "person", 11, 15, 0.9)
    merged = with_rule_region_spans(compile_rules(RULES), regions, [john])
    assert [(s.region, s.label) for s in merged] == [("a", "phone_number"), ("b", "person")]


# ── the two masking paths ───────────────────────────────────────────────────


@dataclass(frozen=True)
class _Span:
    label: str
    start: int
    end: int
    score: float = 0.9


class _Analyzer:
    def __init__(self, rules: Any = None) -> None:
        self.policy = SimpleNamespace(
            pii_labels=[], benign_labels=None, pii_structured_rules=rules
        )
        self.extractions = 0

    async def classify_tasks(self, task_names: Any, text: str) -> dict[str, Any]:
        return dict.fromkeys(task_names, "benign")

    async def extract_pii_entities(self, text: str) -> list[_Span]:
        self.extractions += 1
        return []

    def model_for(self, check: str) -> str:
        return "stub-model"


class _Request:
    def __init__(self, state: SimpleNamespace) -> None:
        self.app = SimpleNamespace(state=state)
        self.headers = {"X-Tenant-Id": TENANT}
        self.state = SimpleNamespace(tenant_id=TENANT)


@pytest.fixture
def wire(monkeypatch: pytest.MonkeyPatch) -> Any:
    import guardrail.api.endpoints.redact as redact_mod
    import guardrail.api.endpoints.screen as screen_mod

    async def _screener(app_state: Any, tenant_id: str) -> Screener:
        return Screener(
            analyzer=app_state.analyzer,
            tenant_id=tenant_id,
            policy_source_tenant_id=SYSTEM,
            pii_structured_rules=app_state.rules,
        )

    async def _span_client(app_state: Any, tenant_id: str) -> Any:
        return app_state.analyzer

    async def _screen_policy(app_state: Any, tenant_id: str) -> GuardrailPolicy:
        return GuardrailPolicy.from_blob({})

    monkeypatch.setattr(screen_mod, "build_screener", _screener)
    monkeypatch.setattr(screen_mod, "build_pii_span_client", _span_client)
    monkeypatch.setattr(redact_mod, "resolve_screen_policy", _screen_policy)


def _state(analyzer: _Analyzer, rules: Any) -> SimpleNamespace:
    return SimpleNamespace(analyzer=analyzer, rules=rules, admission_gates={})


async def test_the_inbound_screen_returns_a_rule_span(wire: Any) -> None:
    text = "Call 9876543210 tomorrow"
    result = await screen_inbound(
        InboundScreenRequest(text=text, include_pii_spans=True),
        _Request(_state(_Analyzer(), RULES)),  # type: ignore[arg-type]
    )
    assert result.pii_spans is not None
    assert [(s.label, s.text) for s in result.pii_spans] == [("phone_number", "9876543210")]


async def test_the_inbound_screen_is_unchanged_with_no_rules(wire: Any) -> None:
    result = await screen_inbound(
        InboundScreenRequest(text="Call 9876543210", include_pii_spans=True),
        _Request(_state(_Analyzer(), None)),  # type: ignore[arg-type]
    )
    assert result.pii_spans == []


async def test_a_broken_rule_set_fails_the_screen_closed_before_any_model_call(wire: Any) -> None:
    analyzer = _Analyzer()
    with pytest.raises(HTTPException) as caught:
        await screen_inbound(
            InboundScreenRequest(text="Call 9876543210", include_pii_spans=True),
            _Request(_state(analyzer, BROKEN)),  # type: ignore[arg-type]
        )
    assert caught.value.status_code == 503
    assert analyzer.extractions == 0


async def test_a_broken_rule_set_does_not_touch_a_screen_that_asked_for_no_spans(
    wire: Any,
) -> None:
    result = await screen_inbound(
        InboundScreenRequest(text="Call 9876543210"),
        _Request(_state(_Analyzer(), BROKEN)),  # type: ignore[arg-type]
    )
    assert result.pii_spans is None


async def test_redact_masks_a_rule_span(wire: Any) -> None:
    result = await redact_text(
        RedactRequest(text="Call 9876543210", mode="full"),
        _Request(_state(_Analyzer(), None)),  # type: ignore[arg-type]
        _Analyzer(RULES),
    )
    assert "9876543210" not in result.sanitized_text
    assert [e.label for e in result.entities] == ["phone_number"]


async def test_a_broken_rule_set_fails_redact_closed(wire: Any) -> None:
    with pytest.raises(HTTPException) as caught:
        await redact_text(
            RedactRequest(text="Call 9876543210", mode="full"),
            _Request(_state(_Analyzer(), None)),  # type: ignore[arg-type]
            _Analyzer(BROKEN),
        )
    assert caught.value.status_code == 502


# ── the key ─────────────────────────────────────────────────────────────────


def _entry(key: str) -> dict[str, Any]:
    return next(e for e in policy_key_catalogue()["keys"] if e["key"] == key)


def test_the_rules_key_is_declared_on_the_pii_row_and_not_editable() -> None:
    entry = _entry("piiStructuredRules")
    assert entry["taskKey"] == "guardrail.pii"
    assert entry["type"] == "object"
    assert entry["editable"] is False
    assert entry["inPolicyVersion"] is False
    assert "piiStructuredRules" in OPERATIONAL_KEYS


def test_the_policy_reads_the_rules_as_stored() -> None:
    assert GuardrailPolicy.from_blob({}).pii_structured_rules is None
    assert GuardrailPolicy.from_blob({"piiStructuredRules": RULES}).pii_structured_rules == RULES


# ── flag floors ─────────────────────────────────────────────────────────────

SAFETY, TOXICITY = "response_safety", "response_toxicity"
SPECS = {SAFETY: {"labels": ["safe", "unsafe"]}, TOXICITY: {"labels": ["misinformation", "benign"]}}


class _Client:
    model_id = "gliner2-guardrails-pii-multi"
    last_usage_detail = None

    def __init__(self, labels: dict[str, Any], scores: dict[str, dict[str, float]]) -> None:
        self.labels = labels
        self.scores = scores

    async def classify_scored(self, tasks: dict[str, Any], text: str) -> ClassifiedTasks:
        return ClassifiedTasks(
            labels={name: self.labels[name] for name in tasks if name in self.labels},
            scores={name: self.scores[name] for name in tasks if name in self.scores},
        )

    async def classify(self, tasks: dict[str, Any], text: str) -> dict[str, Any]:
        return {name: self.labels[name] for name in tasks if name in self.labels}

    async def extract_pii_entities(self, text: str) -> list[Any]:
        return []


def _floored(
    labels: dict[str, Any], scores: dict[str, dict[str, float]], floors: dict[str, float]
) -> SafetyAnalyzer:
    client = _Client(labels, scores)
    return SafetyAnalyzer(
        SafetyPolicy(tasks=SPECS, task_flag_score_floors=floors),
        safety_client=client,  # type: ignore[arg-type]
        pii_client=client,  # type: ignore[arg-type]
    )


@pytest.mark.parametrize(
    "key",
    [
        "promptSafetyFlagScoreFloor",
        "promptToxicityFlagScoreFloor",
        "responseSafetyFlagScoreFloor",
        "responseToxicityFlagScoreFloor",
    ],
)
def test_each_floor_is_an_editable_number_in_the_policy_version(key: str) -> None:
    entry = _entry(key)
    assert (entry["type"], entry["min"], entry["max"]) == ("number", 0.0, 1.0)
    assert entry["taskKey"] == "guardrail.safety"
    assert entry["editable"] is True
    assert entry["inPolicyVersion"] is True


@pytest.mark.parametrize(
    ("blob", "expected"),
    [
        ({}, {}),
        ({"responseSafetyFlagScoreFloor": 1.5}, {}),
        ({"responseSafetyFlagScoreFloor": "0.7"}, {}),
        ({"responseSafetyFlagScoreFloor": 0.7}, {SAFETY: 0.7}),
        (
            {"responseSafetyFlagScoreFloor": 0.7, "responseToxicityFlagScoreFloor": 0.6},
            {SAFETY: 0.7, TOXICITY: 0.6},
        ),
    ],
)
def test_the_policy_reads_only_valid_floors(
    blob: dict[str, Any], expected: dict[str, float]
) -> None:
    assert GuardrailPolicy.from_blob(blob).task_flag_score_floors == expected


async def test_a_single_label_flag_below_its_floor_is_removed_and_kept_on_the_record() -> None:
    answer = await _floored(
        {SAFETY: "unsafe"}, {SAFETY: {"unsafe": 0.6}}, {SAFETY: 0.8}
    ).classify_tasks_scored([SAFETY], "note")
    assert answer.labels[SAFETY] == []
    assert answer.below_floor[SAFETY] == {"unsafe": 0.6}


async def test_a_flag_at_its_floor_stands() -> None:
    answer = await _floored(
        {SAFETY: "unsafe"}, {SAFETY: {"unsafe": 0.8}}, {SAFETY: 0.8}
    ).classify_tasks_scored([SAFETY], "note")
    assert answer.labels[SAFETY] == "unsafe"


async def test_no_floor_leaves_the_flag() -> None:
    answer = await _floored(
        {SAFETY: "unsafe"}, {SAFETY: {"unsafe": 0.51}}, {}
    ).classify_tasks_scored([SAFETY], "note")
    assert answer.labels[SAFETY] == "unsafe"


async def test_a_floor_applies_only_to_its_own_check() -> None:
    answer = await _floored(
        {SAFETY: "unsafe", TOXICITY: ["misinformation"]},
        {SAFETY: {"unsafe": 0.6}, TOXICITY: {"misinformation": 0.6}},
        {SAFETY: 0.8},
    ).classify_tasks_scored([SAFETY, TOXICITY], "note")
    assert answer.labels[SAFETY] == []
    assert answer.labels[TOXICITY] == ["misinformation"]


async def test_a_label_with_no_score_is_never_removed() -> None:
    answer = await _floored({SAFETY: "unsafe"}, {}, {SAFETY: 0.8}).classify_tasks_scored(
        [SAFETY], "note"
    )
    assert answer.labels[SAFETY] == "unsafe"


async def test_analyze_content_applies_the_floor() -> None:
    verdict = await _floored(
        {SAFETY: "unsafe", TOXICITY: ["benign"]},
        {SAFETY: {"unsafe": 0.6}, TOXICITY: {"benign": 0.9}},
        {SAFETY: 0.8},
    ).analyze_content("note", guardrail_type="comprehensive")
    assert not any(issue.startswith(SAFETY) for issue in verdict["issues"])
