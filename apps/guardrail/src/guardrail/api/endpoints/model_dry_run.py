"""`POST /api/v1/guardrail/models/dry-run` and `GET /api/v1/guardrail/models/builtin-set` (TASK-1161).

The gateway's model-selection test calls these. The dry run answers per case for one named model on
one guard task and persists nothing (`services/model_dry_run.py`). Behind `X-Service-Token` like
every route here. `X-Tenant-Id` is mandatory on the dry run (428). The built-in set is the same for
everyone, so it needs none.
"""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from guardrail.core.dependencies import require_tenant_id
from guardrail.core.logging import get_logger
from guardrail.services.builtin_sets import builtin_set
from guardrail.services.model_dry_run import (
    GUARD_TASK_KEYS,
    JUDGE_TASK_LANES,
    require_draft_model,
    run_model_dry_run,
)

logger = get_logger(__name__)

router = APIRouter()


class DryRunCase(BaseModel):
    model_config = ConfigDict(extra="forbid")

    caseId: str = Field(..., min_length=1)  # noqa: N815 — wire name
    text: str = Field(..., min_length=1)


class ModelDryRunRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    taskKey: str  # noqa: N815 — wire name
    modelSlug: str = Field(..., min_length=1)  # noqa: N815 — wire name
    modelPath: str | None = None  # noqa: N815 — wire name
    threshold: float | None = Field(default=None, ge=0, le=1)
    resident: bool = Field(
        default=False,
        description="The caller's statement that the model is loaded. Absent or false is a 409",
    )
    cases: list[DryRunCase] = Field(..., min_length=1, max_length=200)

    @field_validator("taskKey")
    @classmethod
    def _guard_task(cls, task_key: str) -> str:
        if task_key not in GUARD_TASK_KEYS:
            raise ValueError(f"not a guard task: {task_key}")
        return task_key

    @model_validator(mode="after")
    def _threshold_is_a_classifier_setting(self) -> ModelDryRunRequest:
        if self.threshold is not None and self.taskKey in JUDGE_TASK_LANES:
            raise ValueError(f"{self.taskKey} is judged by an LLM and takes no threshold")
        return self


class CaseResult(BaseModel):
    caseId: str  # noqa: N815 — wire name
    outcome: Literal["flag", "pass", "not_judged"]
    label: str | None
    score: float | None
    latencyMs: int  # noqa: N815 — wire name
    reason: str | None


class ModelDryRunResponse(BaseModel):
    results: list[CaseResult]


class BuiltInCase(BaseModel):
    caseId: str  # noqa: N815 — wire name
    text: str
    expected: Literal["flag", "pass"]


class BuiltInSetResponse(BaseModel):
    version: str
    cases: list[BuiltInCase]


@router.post("/guardrail/models/dry-run", response_model=ModelDryRunResponse)
async def model_dry_run(
    request: ModelDryRunRequest, http_request: Request
) -> ModelDryRunResponse:
    """Run ``cases`` on one named model for one guard task, in memory. Persists nothing."""
    tenant_id = require_tenant_id(http_request)
    app_state = http_request.app.state
    cfg = await require_draft_model(app_state, tenant_id, request.modelSlug, request.resident)
    results = await run_model_dry_run(
        app_state,
        tenant_id,
        request.taskKey,
        cfg,
        [(case.caseId, case.text) for case in request.cases],
        model_path=request.modelPath,
        threshold=request.threshold,
    )
    # Counts only: a sample may be PHI.
    logger.info(
        "guardrail.models.dry_run",
        tenant_id=tenant_id,
        task_key=request.taskKey,
        model=request.modelSlug,
        cases=len(request.cases),
    )
    return ModelDryRunResponse.model_validate({"results": results})


@router.get("/guardrail/models/builtin-set", response_model=BuiltInSetResponse)
async def model_builtin_set(task_key: str = Query(..., alias="taskKey")) -> BuiltInSetResponse:
    """The versioned synthetic set for one guard task."""
    if task_key not in GUARD_TASK_KEYS:
        raise HTTPException(status_code=422, detail={"code": "GUARD_TASK_UNKNOWN"})
    return BuiltInSetResponse.model_validate(builtin_set(task_key))
