from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from nlp.api import api_router
from nlp.core.bounds import INPUT_EXCEEDS_WINDOW, InputExceedsWindow
from nlp.core.config import settings
from nlp.core.internal_auth import assert_internal_access_token
from nlp.core.logging import get_logger, setup_logging
from nlp.core.observability import setup_opentelemetry, setup_prometheus
from nlp.core.recycle import RecycleMiddleware
from nlp.lifespan import lifespan
from nlp.residency import residency_router
from nlp.utils import is_production

logger = get_logger(__name__)


def get_app() -> FastAPI:
    # Logging FIRST, before anything in this factory can emit (TASK-987 B-1).
    # The container ENTRYPOINT is `uvicorn --factory nlp.app:get_app`, so
    # `nlp/main.py`'s import-time `setup_logging()` never runs in the image and
    # every line below would otherwise be unconfigured console text. Idempotent,
    # so the later `setup_opentelemetry` call re-entering it is free.
    setup_logging()

    # The container's ENTRYPOINT is `uvicorn --factory nlp.app:get_app`, so this
    # factory IS the start path: a deployed process with no internal credential
    # refuses to start here rather than serving compiled defaults in silence
    # (TASK-892 D-3). Local dev gets one error-level line and carries on.
    assert_internal_access_token()

    logger.info("Initializing FastAPI application...")

    app = FastAPI(
        title="Medical Entity Recognition & NLP Service",
        description="AI-powered medical entity extraction service for AgenticSDK",
        version="1.0.0",
        docs_url="/docs" if not is_production() else None,
        redoc_url="/redoc" if not is_production() else None,
        lifespan=lifespan,
    )

    @app.get("/", include_in_schema=False)
    async def root() -> JSONResponse:
        return JSONResponse({"service": "Medical Entity Recognition & NLP", "version": "1.0.0"})

    # Expose settings on app.state (parity with the other Python services) and
    # enforce inter-service auth. Added before CORS so CORS stays
    # outermost; an empty service_token is a dev / hermetic-CI bypass. The
    # middleware reads the token from the nlp.core.config singleton at dispatch.
    app.state.settings = settings

    from nlp.api.middleware.auth import ServiceAuthMiddleware

    app.add_middleware(ServiceAuthMiddleware)

    # TASK-1047 FC-8: graceful worker recycling after a response is delivered.
    app.add_middleware(RecycleMiddleware)

    # Observability HERE, in the factory — never from the lifespan (TASK-987
    # B-1). Starlette builds `middleware_stack` on the first `__call__`, and the
    # lifespan scope IS a `__call__`, so an `add_middleware` from inside the
    # lifespan raises "Cannot add middleware after an application has started".
    # `hope_obs` catches that and degrades to a single warning, so the failure is
    # silent: NLP shipped with no request-context and no access-log middleware,
    # no `request_id`, no `tenant_id`, no `duration_ms` and no echoed
    # `X-Request-ID`, while its suite stayed green. Added after ServiceAuth and
    # before CORS so the stack matches stt's proven order (CORS outermost,
    # request context inside it, auth innermost).
    setup_opentelemetry(app)

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.security.cors_origins,
        # The DECLARED knob, not a literal: `SecurityConfig` refuses the
        # wildcard-origins + credentials pairing at validation, so this can
        # never re-open it.
        allow_credentials=settings.security.cors_allow_credentials,
        allow_methods=settings.security.cors_methods,
        allow_headers=["*"],
    )

    setup_prometheus(app)

    app.add_exception_handler(InputExceedsWindow, input_exceeds_window_handler)
    app.add_exception_handler(HTTPException, http_exception_handler)
    app.add_exception_handler(Exception, general_exception_handler)

    app.include_router(api_router)
    # TASK-1005 — the model-residency agent the gateway controller drives.
    app.include_router(residency_router())

    return app


async def input_exceeds_window_handler(request: Request, exc: Exception) -> JSONResponse:
    """FC-8: 413 with the frozen body. Callers window their input; nothing is truncated."""
    max_chars = exc.max_chars if isinstance(exc, InputExceedsWindow) else 0
    return JSONResponse(
        status_code=413, content={"code": INPUT_EXCEEDS_WINDOW, "maxChars": max_chars}
    )


async def http_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    if isinstance(exc, HTTPException):
        logger.error(f"HTTP {exc.status_code}: {exc.detail}")
        content: dict[str, object] = {"error": exc.detail, "status_code": exc.status_code}
        if isinstance(exc.detail, dict) and "code" in exc.detail:
            # Structured refusal (e.g. MODEL_REQUIRED): stable `code` + readable `error`.
            content = {
                "code": exc.detail["code"],
                "error": exc.detail.get("message", ""),
                "status_code": exc.status_code,
            }
        return JSONResponse(
            status_code=exc.status_code,
            content=content,
            # Headers the raiser set are part of the contract, not decoration:
            # a shed 503 without its `Retry-After` tells the caller nothing
            # about whether to back off or give up.
            headers=exc.headers,
        )
    logger.error(f"Unexpected error: {str(exc)}", exc_info=True)
    return JSONResponse(
        status_code=500, content={"error": "Internal server error", "status_code": 500}
    )


async def general_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    logger.error(f"Unhandled exception: {str(exc)}", exc_info=True)
    return JSONResponse(
        status_code=500, content={"error": "Internal server error", "status_code": 500}
    )
