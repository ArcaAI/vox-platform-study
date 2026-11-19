"""TASK-1182 Phase B — a compiled ``promptTemplateRefs`` entry carries an optional ``policy``.

Phase B made every agent prompt binding store its version mode, and the TypeScript compiler now
freezes it into ``policyBindings.promptTemplateRefs[].policy`` (``compiler.ts``; the normative
schema ``compiled-config.schema.json`` declares it as ``pinned`` | ``latest-approved``). Every
model in ``compiled_config`` is ``extra='forbid'``, so before this the harness refused EVERY
workflow published after Phase B deployed with ``invalid_shape`` at ``load_config`` — found on
dev 2026-11-18, where the first live cascade published one.

The mode says how a reference MOVES (gateway-side); what the harness RUNS is still the stored
``versionNumber``, so the field is admitted and otherwise ignored here.
"""

from __future__ import annotations

import pytest
from pydantic import ValidationError

from harness.temporal.interpreter.compiled_config import CompiledPromptTemplateRef

BASE = {
    "nodeId": "n_presummary",
    "templateId": "14baeb2c-ff93-88d0-89c7-38f3cb99a9a8",
    "versionNumber": 1,
}


@pytest.mark.parametrize("policy", ["pinned", "latest-approved"])
def test_a_ref_with_a_declared_policy_is_admitted(policy: str) -> None:
    ref = CompiledPromptTemplateRef.model_validate({**BASE, "policy": policy})
    assert ref.version_number == 1
    assert ref.policy == policy


def test_a_ref_without_a_policy_is_still_admitted() -> None:
    """Workflow-level bindings and every artifact compiled before Phase B carry no policy."""
    assert CompiledPromptTemplateRef.model_validate(BASE).policy is None


def test_an_unknown_policy_is_refused() -> None:
    with pytest.raises(ValidationError):
        CompiledPromptTemplateRef.model_validate({**BASE, "policy": "latest"})


def test_other_unknown_keys_are_still_refused() -> None:
    with pytest.raises(ValidationError):
        CompiledPromptTemplateRef.model_validate({**BASE, "pinnedAt": "2026-11-18"})
