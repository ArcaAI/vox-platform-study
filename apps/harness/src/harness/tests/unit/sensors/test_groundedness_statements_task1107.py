"""TASK-1107 F5 / OD-4 — the groundedness sensor judges the NOTE'S STATEMENTS against
the transcript.

* claims are the note's sentences, never the NER spans of ``citations_map``;
* an empty premise (no transcript) makes no judge call and reports degraded, named;
* a judge that accepts a per-call verdict schema gets ``{supported: boolean}`` and a
  short output budget.
"""

from __future__ import annotations

from typing import Any

import pytest

from harness.sensors.base import SensorContext
from harness.sensors.inferential.groundedness import (
    NAME,
    VERDICT_MAX_TOKENS,
    VERDICT_SCHEMA,
    GroundednessSensor,
    groundedness_claims,
)

_NOTE = (
    "## History\nPatient reports a dry cough for two weeks.\n\n"
    "## Allergies\nNot discussed\n\n"
    "## Plan\nStart salbutamol inhaler as needed."
)
_TRANSCRIPT = "Doctor: How long the cough? Patient: Two weeks, dry cough."
# NER-span claims as the provenance builder emits them: the sensor must NOT judge these.
_NER_CLAIMS = {
    "claims": [
        {"id": "claim-1", "text": "presents", "section": "S", "evidence": []},
        {"id": "claim-2", "text": "ago", "section": "S", "evidence": []},
        {"id": "claim-3", "text": "500 mg", "section": "P", "evidence": []},
    ]
}


class _Judge:
    model = "stub-judge"

    def __init__(self, *, unsupported: tuple[str, ...] = ()) -> None:
        self.hypotheses: list[str] = []
        self._unsupported = unsupported

    async def complete(
        self,
        messages: list[dict[str, str]],
        *,
        json_mode: bool = False,
        temperature: float | None = None,
        seed: int | None = None,
    ) -> str:
        hypothesis = messages[-1]["content"].split("HYPOTHESIS:\n", 1)[1]
        self.hypotheses.append(hypothesis)
        bad = any(marker in hypothesis.lower() for marker in self._unsupported)
        return '{"supported": false}' if bad else '{"supported": true}'


class _SchemaJudge(_Judge):
    """A judge whose transport accepts a per-call verdict schema + output budget."""

    def __init__(self) -> None:
        super().__init__()
        self.kwargs: list[dict[str, Any]] = []

    async def complete(  # type: ignore[override]
        self,
        messages: list[dict[str, str]],
        *,
        json_mode: bool = False,
        temperature: float | None = None,
        seed: int | None = None,
        response_schema: dict[str, Any] | None = None,
        max_tokens: int | None = None,
    ) -> str:
        self.kwargs.append({"response_schema": response_schema, "max_tokens": max_tokens})
        return await super().complete(messages, json_mode=json_mode, temperature=temperature)


def _ctx(*, transcript: str = _TRANSCRIPT, note: str = _NOTE) -> SensorContext:
    return SensorContext(note_text=note, transcript_text=transcript, citations_map=_NER_CLAIMS)


@pytest.mark.asyncio
async def test_claims_are_the_notes_sentences_not_ner_spans() -> None:
    judge = _Judge(unsupported=("salbutamol",))

    result = await GroundednessSensor(threshold=0.8).arun(_ctx(), judge=judge)

    assert sorted(judge.hypotheses) == [
        "Patient reports a dry cough for two weeks.",
        "Start salbutamol inhaler as needed.",
    ]
    assert result.details["total"] == 2
    assert result.score == pytest.approx(0.5)
    assert result.claims_flagged == ["stmt-2"]
    assert result.details["sections"] == ["P"]


def test_groundedness_claims_is_what_the_sensor_judges() -> None:
    assert [c["text"] for c in groundedness_claims(_ctx())] == [
        "Patient reports a dry cough for two weeks.",
        "Start salbutamol inhaler as needed.",
    ]


@pytest.mark.asyncio
async def test_empty_premise_makes_no_judge_call_and_degrades_with_a_reason() -> None:
    judge = _Judge()

    result = await GroundednessSensor().arun(_ctx(transcript="  "), judge=judge)

    assert judge.hypotheses == []
    assert result.name == NAME
    assert result.degraded is True
    assert result.passed is False
    assert "premise" in result.details["reason"]


@pytest.mark.asyncio
async def test_a_schema_capable_judge_gets_the_verdict_schema_and_a_short_budget() -> None:
    judge = _SchemaJudge()

    await GroundednessSensor().arun(_ctx(), judge=judge)

    assert judge.kwargs and all(
        k == {"response_schema": VERDICT_SCHEMA, "max_tokens": VERDICT_MAX_TOKENS}
        for k in judge.kwargs
    )
    assert VERDICT_SCHEMA["properties"] == {"supported": {"type": "boolean"}}
    assert VERDICT_SCHEMA["required"] == ["supported"]
    assert VERDICT_MAX_TOKENS <= 1024
