"""TASK-1078 (lane N4 relay) — each governed note-plan call names its directive's digest.

apps/text skips screening the per-call note-plan directive (the "Write all sections: …" user
stretch, which scored prompt_safety unsafe 0.85 at trust=instruction on every finalize) ONLY when
``system_governance`` carries a ``directive_digest`` matching that directive: sha256 of the
directive, stripped. A call without governance still sends none; the repair call is unchanged.
"""

from __future__ import annotations

import hashlib

from harness.services.note_plan.executor import (
    NoteCallRequest,
    NoteCallResult,
    execute_plan,
    render_user_prefix,
    with_directive_digest,
)
from harness.tests.unit.note_plan.test_executor_task1045 import _answer, _call_keys
from harness.tests.unit.note_plan.test_system_governance_task1047 import (
    _GOV,
    _plan_with_governance,
)


async def test_a_governed_call_sends_the_digest_of_its_own_directive() -> None:
    _, plan = _plan_with_governance(first=_GOV)
    seen: dict[str, NoteCallRequest] = {}

    async def generate(request: NoteCallRequest) -> NoteCallResult:
        seen[request.call_id] = request
        return NoteCallResult(content=_answer(_call_keys(request)), stats={})

    await execute_plan(plan, system="SYS", user_prefix=render_user_prefix(plan), generate=generate)

    call = plan.calls[0]
    digest = hashlib.sha256(call.directive.strip().encode()).hexdigest()
    sent = seen[call.call_id].system_governance
    assert sent == {**_GOV, "directive_digest": digest}
    assert seen[call.call_id].user.endswith(call.directive)
    assert seen[plan.calls[1].call_id].system_governance is None
    assert _GOV.get("directive_digest") is None  # the plan's own claim is not mutated


def test_the_finalizer_adds_the_digest_to_its_own_governance_for_plan_calls_only() -> None:
    """The governed ``core.agent`` finalizer sends the AGENT's governance, not the plan call's
    (TASK-1047 V7), so the digest is added there too; a repair call (no plan directive) and an
    ungoverned finalizer are sent as before."""
    _, plan = _plan_with_governance(first=_GOV)
    own = {"composed_digest": "agent", "pieces": []}
    call = plan.calls[1]
    request = NoteCallRequest(
        call_id=call.call_id,
        call_index=2,
        section_keys=tuple(call.section_keys),
        system="SYS",
        user=f"prefix\n\n{call.directive}",
        max_tokens=call.max_tokens,
    )
    digest = hashlib.sha256(call.directive.strip().encode()).hexdigest()
    assert with_directive_digest(own, plan, request) == {**own, "directive_digest": digest}
    assert "directive_digest" not in own
    repair = NoteCallRequest(
        call_id="repair",
        call_index=None,
        section_keys=("plan",),
        system="SYS",
        user="u",
        max_tokens=100,
        kind="repair",
    )
    assert with_directive_digest(own, plan, repair) == own
    assert with_directive_digest(None, plan, request) is None
