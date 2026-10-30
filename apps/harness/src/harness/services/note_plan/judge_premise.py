"""The groundedness judge's premise for a NotePlan run: the plan's own source blocks.

TASK-1107 lane E2 (finding 1). The note was written from every data block apps/api composed
into the plan — transcripts, results ``[R<n>]``, uploaded-audio transcripts ``[A<n>]``, the fact
ledger, earlier-encounter background, the pre-summary and the clinician's kept sections — so a
statement is grounded when any of them states it. Judging against the conversation alone made a
line sourced from a result or a recording read as ungrounded and drove a spurious REGEN/FLAG.

The previous AI draft is excluded: it is the note's own earlier output, and judging the note
against itself would make every repeated hallucination "grounded".

Pure, and the blocks are PHI: the caller fetches the plan inside an activity (the plan stays in
apps/api's Redis; only the PHI-free :class:`NotePlanRef` crosses the workflow) and gates the
returned text on the judge's egress transport before it leaves the process.
"""

from __future__ import annotations

from harness.services.note_plan.models import BlockRole, NotePlanV1

#: Block roles that are never a source for a statement in the note.
NOT_A_SOURCE: frozenset[BlockRole] = frozenset({"draft_ai"})


def judge_premise(plan: NotePlanV1) -> str:
    """The plan's source blocks, in plan order, each under its label; ``""`` when it has none."""
    parts = [
        f"{block.label}\n{block.content.strip()}"
        for block in plan.blocks
        if block.role not in NOT_A_SOURCE and block.content.strip()
    ]
    return "\n\n".join(parts)
