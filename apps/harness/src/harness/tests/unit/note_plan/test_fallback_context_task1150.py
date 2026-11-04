"""TASK-1150 — tiers 2 and 3 serve a note-plan call when the plan FITS the other model.

The owner's inference order wants a task default on another model to serve, but a plan is sized for
one model's context window. So a candidate on another model joins only when it declares a context
length of at least ``plan.budget.context_window``; an undeclared one is dropped, with a stable event.
"""

from __future__ import annotations

import json
from typing import Any

from structlog.testing import capture_logs

from harness.services.note_plan.fallback import PlanAttempt, plan_attempts
from harness.services.note_plan.models import NotePlanV1
from harness.temporal.interpreter.nodes._text_fallback import (
    TextFallbackCandidate,
    read_text_fallback,
)
from harness.tests.unit.note_plan.test_coverage_task1045 import FIXTURE, SINGLE

DROPPED = "harness.note_plan.candidate_dropped"
PRIMARY = PlanAttempt(provider="lmstudio", model="gemma-4-e2b-it-qat")


def _plan() -> NotePlanV1:
    raw = next(case["plan"] for case in FIXTURE["notePlans"] if case["name"] == SINGLE)
    return NotePlanV1.model_validate(json.loads(json.dumps(raw)))


def _candidate(model_slug: str, provider: str, model: str, **extra: Any) -> TextFallbackCandidate:
    return TextFallbackCandidate.model_validate(
        {
            "kind": "platform-default",
            "agent": {"slug": "note-writer"},
            "modelSlug": model_slug,
            "provider": provider,
            "model": model,
            **extra,
        }
    )


def test_another_model_with_a_bigger_window_joins_with_its_own_identity() -> None:
    plan = _plan()
    override = {"provider": "openai", "connection_id": "conn-1"}
    candidate = _candidate(
        "gpt-4o",
        "openai",
        "gpt-4o-2024",
        contextLength=plan.budget.context_window * 2,
        fundingTier="tenant",
        deploymentKind="CLOUD_API",
        providerOverride=override,
    )

    with capture_logs() as logs:
        attempts = plan_attempts(plan, PRIMARY, [candidate])

    assert attempts == [
        PRIMARY,
        PlanAttempt(
            provider="openai",
            model="gpt-4o-2024",
            funding_tier="tenant",
            deployment_kind="CLOUD_API",
            provider_override=override,
        ),
    ]
    assert [e for e in logs if e["event"] == DROPPED] == []


def test_another_model_with_exactly_the_planned_window_joins() -> None:
    plan = _plan()
    candidate = _candidate("gpt-4o", "openai", "gpt-4o", contextLength=plan.budget.context_window)

    assert plan_attempts(plan, PRIMARY, [candidate])[1:] == [
        PlanAttempt(provider="openai", model="gpt-4o")
    ]


def test_another_model_with_a_smaller_window_is_dropped_and_logged() -> None:
    plan = _plan()
    candidate = _candidate("tiny", "openai", "tiny", contextLength=plan.budget.context_window - 1)

    with capture_logs() as logs:
        attempts = plan_attempts(plan, PRIMARY, [candidate])

    assert attempts == [PRIMARY]
    dropped = [e for e in logs if e["event"] == DROPPED]
    assert len(dropped) == 1
    assert dropped[0]["model_slug"] == "tiny"
    assert dropped[0]["reason"] == "context_too_small"


def test_another_model_with_an_unknown_window_is_dropped_and_logged() -> None:
    with capture_logs() as logs:
        attempts = plan_attempts(_plan(), PRIMARY, [_candidate("mystery", "openai", "mystery")])

    assert attempts == [PRIMARY]
    dropped = [e for e in logs if e["event"] == DROPPED]
    assert len(dropped) == 1
    assert dropped[0]["model_slug"] == "mystery"
    assert dropped[0]["reason"] == "context_length_unknown"


def test_a_same_model_candidate_ignores_the_context_check_entirely() -> None:
    plan = _plan()
    unknown = _candidate(plan.model.slug, "vllm", "a")
    smaller = _candidate(plan.model.slug, "azure", "b", contextLength=1)

    with capture_logs() as logs:
        attempts = plan_attempts(plan, PRIMARY, [unknown, smaller])

    assert attempts == [
        PRIMARY,
        PlanAttempt(provider="vllm", model="a"),
        PlanAttempt(provider="azure-openai", model="b"),
    ]
    assert [e for e in logs if e["event"] == DROPPED] == []


def test_chain_order_and_duplicate_handling_hold_across_models() -> None:
    plan = _plan()
    window = plan.budget.context_window
    chain = [
        _candidate("gpt-4o", "openai", "gpt-4o", contextLength=window),
        _candidate(plan.model.slug, "vllm", "a"),
        _candidate("gpt-4o", "openai", "gpt-4o", contextLength=window),  # the same attempt again
        # Serves what the primary serves: a duplicate, whatever its slug says.
        _candidate("alias", "lmstudio", PRIMARY.model, contextLength=window),
    ]

    assert [(a.provider, a.model) for a in plan_attempts(plan, PRIMARY, chain)] == [
        ("lmstudio", PRIMARY.model),
        ("openai", "gpt-4o"),
        ("vllm", "a"),
    ]


def test_context_length_is_optional_and_reads_by_alias() -> None:
    absent = _candidate("m", "openai", "m")
    assert absent.context_length is None

    assert _candidate("m", "openai", "m", contextLength=8192).context_length == 8192


def test_a_chain_snapshot_without_the_field_still_parses_through_the_block_reader() -> None:
    block = read_text_fallback(
        {
            "textFallback": {
                "chain": [
                    {
                        "kind": "fallback-model",
                        "agent": {"slug": "note-writer"},
                        "modelSlug": "m",
                        "provider": "openai",
                        "model": "m",
                    }
                ]
            }
        }
    )

    assert [c.model_slug for c in block.chain] == ["m"]
    assert block.chain[0].context_length is None
