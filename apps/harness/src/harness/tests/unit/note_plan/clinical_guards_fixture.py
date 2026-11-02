"""The SYSTEM default of ``consultation.note.clinicalGuards`` as a plan carries it. The gateway's descriptor
holds the value; a TS test (``clinical-guards.config.test.ts``) keeps this copy equal to it."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from harness.services.note_plan.models import ClinicalGuards, NotePlanV1
from harness.tests.unit.note_plan.test_coverage_stated_vitals_task1066 import _plan as _bare_plan

CLINICAL_GUARDS = ClinicalGuards.model_validate(
    json.loads((Path(__file__).parent / "clinical_guards_system_default.json").read_text("utf-8"))
)


def guarded(plan: NotePlanV1) -> NotePlanV1:
    return plan.model_copy(update={"clinical_guards": CLINICAL_GUARDS})


def _plan(blocks: list[dict[str, Any]], titles: list[str]) -> NotePlanV1:
    return guarded(_bare_plan(blocks, titles))
