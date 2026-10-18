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
)
from harness.tests.unit.note_plan.test_system_governance_task1047 import (
    _GOV,
    _plan_with_governance,
)
from harness.tests.unit.note_plan.test_executor_task1045 import _answer, _call_keys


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
