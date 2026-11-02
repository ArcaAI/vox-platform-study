"""TASK-1123 AC-2, AC-3 — the workflow NER node forwards the row's taxonomy and exposes assertion."""

from __future__ import annotations

from typing import Any

import pytest

from harness.temporal.interpreter.models import NodeActivityInput, ResolvedAgent
from harness.temporal.interpreter.nodes import core

TAXONOMY = {
    "tokenClassifier": {"assertionEnabled": True},
    "assertion": {"triggers": {"ABSENT": ["no"]}},
}
ENTITY = {
    "text": "wounds",
    "entity_type": "SIGN_SYMPTOM",
    "confidence": 0.9,
    "position": {"start": 3, "end": 9},
    "assertion": "PRESENT",
}


def _agent(meta: dict[str, Any] | None) -> ResolvedAgent:
    model: dict[str, Any] = {
        "role": "primary",
        "slug": "medical-ner",
        "sourceUri": "blaze999/Medical-NER",
        "format": "SAFETENSOR",
    }
    if meta is not None:
        model["metaData"] = meta
    return ResolvedAgent.model_validate(
        {
            "agentId": "a1",
            "agentVersionId": "v1",
            "slug": "medical-ner",
            "versionNumber": 1,
            "task": "NAMED_ENTITY_RECOGNITION",
            "tenantId": "t1",
            "compiledConfig": {
                "task": "NAMED_ENTITY_RECOGNITION",
                "model": {"slug": "medical-ner"},
                "parameters": {},
            },
            "models": [model],
        }
    )


class _Nlp:
    def __init__(self, computed: bool | None) -> None:
        self.computed = computed
        self.kwargs: dict[str, Any] = {}

    async def classify_tokens_raw(self, text: str, **kwargs: Any) -> dict[str, Any]:
        self.kwargs = kwargs
        wire: dict[str, Any] = {"entities": [ENTITY]}
        if self.computed is not None:
            wire["assertion_computed"] = self.computed
        return wire


async def _run(monkeypatch: pytest.MonkeyPatch, meta: dict[str, Any] | None, computed: bool | None):
    async def _noop(*_a: Any, **_k: Any) -> None:
        return None

    nlp = _Nlp(computed)
    monkeypatch.setattr(core, "record_and_flush", _noop)
    monkeypatch.setattr(core, "_nlp_client", lambda _s: nlp)
    monkeypatch.setattr(core, "_bound", lambda _p: {"in": "No wounds"})
    monkeypatch.setattr(core, "_texts", lambda value: [value])
    payload = NodeActivityInput.model_construct(tenant_id="t1")
    result = await core._run_ner(payload, _agent(meta), core.now())
    return nlp, result


@pytest.mark.asyncio
async def test_ac3_forwards_the_row_taxonomy_and_asks_for_validation(monkeypatch):
    nlp, _ = await _run(monkeypatch, {"clinicalTaxonomy": TAXONOMY}, True)
    assert nlp.kwargs["clinical_taxonomy"] == TAXONOMY
    assert nlp.kwargs["apply_label_validators"] is True


@pytest.mark.asyncio
async def test_ac4_exports_the_assertion_when_the_pass_ran(monkeypatch):
    _, result = await _run(monkeypatch, {"clinicalTaxonomy": TAXONOMY}, True)
    assert result.output["data"]["entities"][0]["assertion"] == "PRESENT"


@pytest.mark.asyncio
async def test_ac2_no_taxonomy_sends_none_and_exports_no_assertion(monkeypatch):
    nlp, result = await _run(monkeypatch, {"asr": {}}, None)
    assert nlp.kwargs.get("clinical_taxonomy") is None
    assert nlp.kwargs.get("apply_label_validators") is False
    assert "assertion" not in result.output["data"]["entities"][0]
