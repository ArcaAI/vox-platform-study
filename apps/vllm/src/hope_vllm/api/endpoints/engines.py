"""``POST /api/v1/engines/{warm,unload}`` and ``GET /api/v1/engines`` — the house control routes.

``warm`` loads the engine ``{"model": <slug>}`` resolves to for the calling tenant BEFORE
traffic arrives — the scale-out contract: a router warms a new replica, then routes to it,
so the cold start is paid off the request path. ``engines`` is the pool snapshot (also the
value of the residency heartbeat, TASK-1164 C-2).

``unload`` (TASK-1164 AC-4) is the IMPERATIVE, single-replica form — a dev box or a bare VM.
Through a k8s Service it reaches one random pod, so the cluster path is declarative: the
platform admin lists the slug in the pool's ``evict`` and every replica converges (OD-2).
It resolves the slug for the calling tenant like ``warm`` does, then unloads every resident
version of THAT row (an edited row may leave its old runtime key resident): drain the held
leases up to the drain window, shut down, free the GPU memory. A pin is refused 409
``ENGINE_PINNED`` unless ``force`` — and a forced pin comes back on the next control-plane
refresh, which re-warms every pin; to keep it out, drop it from ``pins``.

``warm`` tells a permanent build refusal from an outage, like ``/v1/audio/transcriptions``:
a refusal that is a fact about the model (``NOT_SERVABLE_BUILD_CODES``: its family does not
fit its weights) is 409 with that code; loading, unloading, a busy pool or a failed build
stay 503.

House error shape (``{"detail": {"code", "message"}}``), not the OpenAI one: these routes
are HOPE's own, called by HOPE tooling.
"""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from hope_vllm.core.serving_spec_client import (
    ModelNotFound,
    ModelNotServable,
    ServingSpecUnavailable,
)
from hope_vllm.engine.base import EngineBuildRefused
from hope_vllm.engine.pool import (
    NOT_SERVABLE_BUILD_CODES,
    EngineCapacityError,
    EngineLoadError,
    EngineNotResidentError,
    EnginePinnedError,
    EnginePool,
    EngineUnloadingError,
    RuntimeKeySpecMismatchError,
)
from hope_vllm.spec import ResolvedServingSpec

router = APIRouter(tags=["engines"])

_RETRY_AFTER_S = "1"


class WarmRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    model: str = Field(min_length=1)


class WarmResponse(BaseModel):
    runtime_key: str
    already_resident: bool
    load_seconds: float


class UnloadRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    model: str = Field(min_length=1)
    force: bool = Field(default=False, strict=True)


class UnloadResponse(BaseModel):
    model: str
    #: The runtime keys unloaded (every resident version of the row the slug resolved to).
    unloaded: list[str]
    #: ``False`` when a lease was still held at the end of the drain window and was dropped.
    drained: bool


def _error(
    status: int, code: str, message: str, headers: dict[str, str] | None = None
) -> HTTPException:
    return HTTPException(
        status_code=status, detail={"code": code, "message": message}, headers=headers
    )


def require_tenant(x_tenant_id: Annotated[str | None, Header()] = None) -> str:
    """``X-Tenant-Id`` is mandatory on tenant-scoped internal work (owner directive)."""
    tenant = (x_tenant_id or "").strip()
    if not tenant:
        raise _error(400, "TENANT_ID_REQUIRED", "X-Tenant-Id header is required")
    return tenant


async def _resolve(request: Request, slug: str, tenant_id: str) -> ResolvedServingSpec:
    try:
        spec: ResolvedServingSpec = await request.app.state.serving_spec_client.resolve(
            slug, tenant_id
        )
    except ModelNotFound as exc:
        raise _error(404, "MODEL_NOT_FOUND", str(exc)) from None
    except ModelNotServable as exc:
        raise _error(409, "MODEL_NOT_SERVABLE", f"{exc.reason}: {exc}") from None
    except ServingSpecUnavailable as exc:
        raise _error(
            503, "SERVING_SPEC_UNAVAILABLE", str(exc), headers={"Retry-After": _RETRY_AFTER_S}
        ) from None
    return spec


@router.post("/engines/warm", response_model=WarmResponse)
async def warm(
    body: WarmRequest,
    request: Request,
    tenant_id: Annotated[str, Depends(require_tenant)],
) -> WarmResponse:
    reason = request.app.state.engine_factory.availability()
    if reason is not None:
        raise _error(503, "ENGINE_BACKEND_UNAVAILABLE", reason)
    spec = await _resolve(request, body.model, tenant_id)
    pool: EnginePool = request.app.state.engine_pool
    try:
        load_seconds, already = await pool.warm(spec)
    except ModelNotServable as exc:
        raise _error(409, "MODEL_NOT_SERVABLE", f"{exc.reason}: {exc}") from None
    except EngineCapacityError:
        raise _error(
            503,
            "ENGINE_CAPACITY",
            "every resident engine is busy and this pool has no room for another",
            headers={"Retry-After": _RETRY_AFTER_S},
        ) from None
    except RuntimeKeySpecMismatchError:
        raise _error(
            409,
            "RUNTIME_KEY_SPEC_MISMATCH",
            f"runtime key {spec.runtime_key} is resident with different weights",
        ) from None
    except EngineUnloadingError as exc:
        raise _error(
            503, "MODEL_UNLOADING", str(exc), headers={"Retry-After": _RETRY_AFTER_S}
        ) from None
    except (EngineLoadError, EngineBuildRefused) as exc:
        # A refusal that is a fact about the model is permanent: 409, like the OpenAI
        # route's `model_not_servable`, so no caller retries it. The rest is an outage.
        status = 409 if exc.code in NOT_SERVABLE_BUILD_CODES else 503
        raise _error(status, exc.code, str(exc)) from None
    return WarmResponse(
        runtime_key=spec.runtime_key, already_resident=already, load_seconds=round(load_seconds, 3)
    )


@router.post("/engines/unload", response_model=UnloadResponse)
async def unload(
    body: UnloadRequest,
    request: Request,
    tenant_id: Annotated[str, Depends(require_tenant)],
) -> UnloadResponse:
    spec = await _resolve(request, body.model, tenant_id)
    pool: EnginePool = request.app.state.engine_pool
    keys = pool.resident_keys(spec.slug, spec.tenant_id)
    if not keys:
        raise _error(
            404, "ENGINE_NOT_RESIDENT", f"model '{body.model}' is not resident on this replica"
        )
    pinned = [key for key in keys if pool.is_pinned(key)]
    if pinned and not body.force:
        raise _error(
            409,
            "ENGINE_PINNED",
            f"model '{body.model}' is pinned in this pool; pass force to unload it anyway",
        )
    unloaded: list[str] = []
    drained = True
    for key in keys:
        try:
            drained = await pool.unload(key, force=body.force) and drained
        except EngineNotResidentError:  # evicted or unloaded meanwhile: already gone
            continue
        except EnginePinnedError:  # pinned meanwhile by a control-plane refresh
            raise _error(
                409,
                "ENGINE_PINNED",
                f"model '{body.model}' is pinned in this pool; pass force to unload it anyway",
            ) from None
        unloaded.append(key)
    if not unloaded:
        raise _error(
            404, "ENGINE_NOT_RESIDENT", f"model '{body.model}' is not resident on this replica"
        )
    return UnloadResponse(model=body.model, unloaded=unloaded, drained=drained)


@router.get("/engines")
async def engines(request: Request) -> dict[str, Any]:
    snapshot: dict[str, Any] = request.app.state.engine_pool.snapshot()
    return snapshot
