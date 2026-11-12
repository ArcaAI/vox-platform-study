"""TDD tests for request lifecycle logging (Task 2.4) and generation audit (Task 2.5).

Tests cover:
- AccessLogMiddleware: one http.request line per request, with latency (TASK-1180)
- GenerationAuditLogger: structured audit events for HIPAA compliance
- End-to-end endpoint integration for generation audit

RED: Written before implementation.
"""

from __future__ import annotations

import dataclasses
from unittest.mock import AsyncMock

import pytest
import pytest_asyncio
import structlog.contextvars
import structlog.testing
from httpx import ASGITransport, AsyncClient

from text.core.config import Settings
from text.models.task import TaskState, TaskStatus
from text.providers.base import ProviderRegistry

#: TASK-985 (M-44) — a path no router claims. The shared access-log middleware
#: now excludes every PROBE spelling (`/health*`, `/ready`, `/live`, `/metrics`,
#: bare and `/api/v1`-prefixed): 913 `request.complete` lines an hour on an idle
#: pod buried the lines that answer real questions. These tests are about the LOG
#: LINE, not the handler, so they ask for something unrouted — a 404 still
#: traverses RequestContext + AccessLog and carries the same fields.
#: An unrouted path does NOT reliably answer 404. Five of the six services run a
#: service-token middleware that refuses an UNKNOWN path BEFORE FastAPI can route
#: it, so the same request is 401 there — and on guardrail the reject branch is
#: only reached when `accepted_service_tokens` is non-empty, which makes the status
#: depend on whether an env file supplied a token. Asserting either one pins the
#: ENVIRONMENT, not the behaviour. These tests are about the LOG LINE, and both
#: statuses traverse RequestContext and AccessLog identically, so accept both.
#: (TASK-990 F7 found `/api/v1/health/startup` the same way: a missing route
#: wearing an auth error's clothes.)
_UNROUTED_STATUSES = (401, 404)

_NON_PROBE_PATH = "/api/v1/__access_log_subject__"

# ── Shared fixtures ──


@pytest.fixture(autouse=True)
def _reset_structlog():
    """Reset structlog so capture_logs() can intercept cached loggers.

    Other test modules may call setup_logging() which sets
    cache_logger_on_first_use=True, making module-level loggers
    immune to capture_logs(). We force-reset and disable caching.
    """
    structlog.reset_defaults()
    structlog.configure(cache_logger_on_first_use=False)
    structlog.contextvars.clear_contextvars()
    yield
    structlog.contextvars.clear_contextvars()
    structlog.reset_defaults()


def _make_settings(**overrides) -> Settings:
    defaults = {
        "port": 5099,
        "log_level": "debug",
    }
    defaults.update(overrides)
    return Settings(**defaults)


@pytest.fixture
def mock_provider_registry():
    registry = ProviderRegistry()
    mock_provider = AsyncMock()
    mock_provider.generate = AsyncMock(
        return_value=(
            "Generated text!",
            "",
            {"prompt_tokens": 15, "completion_tokens": 25, "total_tokens": 40},
        )
    )
    mock_provider.health_check = AsyncMock(return_value=True)
    registry.register("ollama", mock_provider)
    return registry


@pytest.fixture
def mock_task_manager():
    tm = AsyncMock()
    tm.create_task = AsyncMock(
        return_value=TaskState(
            task_id="task-gen-audit-1",
            status=TaskStatus.PENDING,
            provider="ollama",
            model="llama3.2:latest",
        )
    )
    tm.update_task = AsyncMock(
        return_value=TaskState(
            task_id="task-gen-audit-1",
            status=TaskStatus.RUNNING,
            provider="ollama",
            model="llama3.2:latest",
        )
    )
    return tm


@pytest_asyncio.fixture
async def app(mock_provider_registry, mock_task_manager):
    from text.main import create_app

    settings = _make_settings()
    application = create_app(settings_override=settings)
    application.state.provider_registry = mock_provider_registry
    application.state.task_manager = mock_task_manager
    return application


@pytest_asyncio.fixture
async def client(app):
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as c:
        yield c


# ═══════════════════════════════════════════════════════════════════════════
# Task 2.4 — RequestLoggingMiddleware
# ═══════════════════════════════════════════════════════════════════════════


class TestRequestStartLogged:
    """TASK-1180: there is no "request started" line (contract §4.2) — one line per request."""

    @pytest.mark.asyncio
    async def test_request_start_logged(self, client):
        with structlog.testing.capture_logs() as cap_logs:
            await client.get(_NON_PROBE_PATH)

        events = [log_line.get("event") for log_line in cap_logs]
        assert "request.start" not in events
        assert events.count("http.request") == 1, events


class TestRequestCompleteLogged:
    """``http.request`` is emitted once when a request finishes (TASK-1180)."""

    @pytest.mark.asyncio
    async def test_request_complete_logged(self, client):
        with structlog.testing.capture_logs() as cap_logs:
            resp = await client.get(_NON_PROBE_PATH)

        assert resp.status_code in _UNROUTED_STATUSES  # see _UNROUTED_STATUSES
        complete_logs = [
            log_line for log_line in cap_logs if log_line.get("event") == "http.request"
        ]
        assert (
            len(complete_logs) == 1
        ), f"Expected http.request, got events: {[log_line.get('event') for log_line in cap_logs]}"
        log = complete_logs[0]
        assert log["method"] == "GET"
        # The route TEMPLATE, never the raw path; an unrouted path has none.
        assert log["route"] == "<unmatched>"
        assert "path" not in log
        assert log["statusCode"] in _UNROUTED_STATUSES
        assert log["log_level"] == "info"
        assert "durationMs" in log


class TestRequestFailedLogged:
    """An unhandled exception is a ``statusCode: 500`` access line at warn, with no error text."""

    @pytest.mark.asyncio
    async def test_request_failed_logged(self, app):
        @app.get("/api/v1/_test_explode")
        async def _explode():
            raise RuntimeError("boom")

        transport = ASGITransport(app=app, raise_app_exceptions=False)
        async with AsyncClient(transport=transport, base_url="http://test") as c:
            with structlog.testing.capture_logs() as cap_logs:
                _resp = await c.get("/api/v1/_test_explode")

        failed_logs = [
            log_line for log_line in cap_logs if log_line.get("event") == "http.request"
        ]
        assert (
            len(failed_logs) == 1
        ), f"Expected http.request, got events: {[log_line.get('event') for log_line in cap_logs]}"
        log = failed_logs[0]
        assert log["method"] == "GET"
        assert log["route"] == "/api/v1/_test_explode"
        assert log["statusCode"] == 500
        assert log["log_level"] == "warning"
        assert "durationMs" in log
        assert "error" not in log  # never str(exc): it can carry PHI
        assert log["errorType"] == "RuntimeError"


class TestDurationMsPositive:
    """durationMs on the access line must be a positive number."""

    @pytest.mark.asyncio
    async def test_duration_ms_is_positive(self, client):
        with structlog.testing.capture_logs() as cap_logs:
            await client.get(_NON_PROBE_PATH)

        complete_logs = [
            log_line for log_line in cap_logs if log_line.get("event") == "http.request"
        ]
        assert len(complete_logs) == 1
        assert complete_logs[0]["durationMs"] > 0


class TestLoggingIncludesRequestId:
    """Logs emitted by RequestLoggingMiddleware include request_id from contextvars.

    structlog.testing.capture_logs() replaces the processor chain, so
    merge_contextvars never runs.  Instead we verify that the contextvars
    contain request_id during middleware execution by capturing them inside
    an endpoint handler that runs within the middleware stack.
    """

    @pytest.mark.asyncio
    async def test_logging_includes_request_id(self, app):
        captured_ctx: dict = {}

        @app.get("/api/v1/_test_logging_ctx")
        async def _capture_ctx():
            captured_ctx.update(structlog.contextvars.get_contextvars())
            return {"ok": True}

        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as c:
            with structlog.testing.capture_logs() as cap_logs:
                resp = await c.get(
                    "/api/v1/_test_logging_ctx",
                    headers={"X-Request-ID": "trace-abc-789"},
                )

        assert resp.status_code == 200
        assert captured_ctx.get("requestId") == "trace-abc-789"

        access_logs = [log_line for log_line in cap_logs if log_line.get("event") == "http.request"]
        assert len(access_logs) == 1


# ═══════════════════════════════════════════════════════════════════════════
# Task 2.5 — GenerationAuditLogger
# ═══════════════════════════════════════════════════════════════════════════


class TestGenerationAuditEventFields:
    """GenerationAuditEvent dataclass has every required field."""

    def test_generation_audit_event_has_all_fields(self):
        from text.services.generation_audit import GenerationAuditEvent

        field_names = {f.name for f in dataclasses.fields(GenerationAuditEvent)}
        required = {
            "request_id",
            "timestamp",
            "provider",
            "model",
            "status",
            "prompt_tokens",
            "completion_tokens",
            "total_tokens",
            "latency_ms",
            "finish_reason",
            "error",
        }
        assert required.issubset(field_names), f"Missing: {required - field_names}"


class TestSuccessfulGenerationAudit:
    """Successful generation emits audit at INFO level."""

    def test_successful_generation_emits_audit(self):
        from text.services.generation_audit import GenerationAuditEvent, GenerationAuditLogger

        logger = GenerationAuditLogger()
        event = GenerationAuditEvent(
            request_id="req-001",
            timestamp="2026-02-28T12:00:00Z",
            provider="ollama",
            model="llama3.2:latest",
            status="completed",
            prompt_tokens=15,
            completion_tokens=25,
            total_tokens=40,
            latency_ms=350,
            finish_reason="stop",
        )

        with structlog.testing.capture_logs() as cap_logs:
            logger.log_generation(event)

        audit_logs = [log_line for log_line in cap_logs if log_line["event"] == "generation.audit"]
        assert len(audit_logs) == 1
        assert audit_logs[0]["log_level"] == "info"


class TestFailedGenerationAudit:
    """Failed generation emits audit at ERROR level."""

    def test_failed_generation_emits_audit(self):
        from text.services.generation_audit import GenerationAuditEvent, GenerationAuditLogger

        logger = GenerationAuditLogger()
        event = GenerationAuditEvent(
            request_id="req-002",
            timestamp="2026-02-28T12:01:00Z",
            provider="azure",
            model="gpt-4o",
            status="failed",
            prompt_tokens=10,
            completion_tokens=0,
            total_tokens=10,
            latency_ms=1200,
            finish_reason="error",
            error="Provider timeout",
        )

        with structlog.testing.capture_logs() as cap_logs:
            logger.log_generation(event)

        audit_logs = [log_line for log_line in cap_logs if log_line["event"] == "generation.audit"]
        assert len(audit_logs) == 1
        assert audit_logs[0]["log_level"] == "error"
        assert audit_logs[0]["error"] == "Provider timeout"


class TestAuditIncludesTokenCounts:
    """Audit event includes prompt_tokens, completion_tokens, total_tokens."""

    def test_audit_includes_token_counts(self):
        from text.services.generation_audit import GenerationAuditEvent, GenerationAuditLogger

        logger = GenerationAuditLogger()
        event = GenerationAuditEvent(
            request_id="req-003",
            timestamp="2026-02-28T12:02:00Z",
            provider="ollama",
            model="llama3.2:latest",
            status="completed",
            prompt_tokens=100,
            completion_tokens=200,
            total_tokens=300,
            latency_ms=500,
            finish_reason="stop",
        )

        with structlog.testing.capture_logs() as cap_logs:
            logger.log_generation(event)

        audit_logs = [log_line for log_line in cap_logs if log_line["event"] == "generation.audit"]
        assert len(audit_logs) == 1
        assert audit_logs[0]["prompt_tokens"] == 100
        assert audit_logs[0]["completion_tokens"] == 200
        assert audit_logs[0]["total_tokens"] == 300


class TestAuditIncludesLatency:
    """Audit event includes latency_ms."""

    def test_audit_includes_latency(self):
        from text.services.generation_audit import GenerationAuditEvent, GenerationAuditLogger

        logger = GenerationAuditLogger()
        event = GenerationAuditEvent(
            request_id="req-004",
            timestamp="2026-02-28T12:03:00Z",
            provider="bedrock",
            model="claude-3-sonnet",
            status="completed",
            prompt_tokens=50,
            completion_tokens=75,
            total_tokens=125,
            latency_ms=800,
            finish_reason="stop",
        )

        with structlog.testing.capture_logs() as cap_logs:
            logger.log_generation(event)

        audit_logs = [log_line for log_line in cap_logs if log_line["event"] == "generation.audit"]
        assert len(audit_logs) == 1
        assert audit_logs[0]["latency_ms"] == 800


class TestEndpointEmitsGenerationAudit:
    """POST /generate emits a generation.audit event end-to-end."""

    @pytest_asyncio.fixture
    async def gen_client(self, mock_provider_registry, mock_task_manager):
        from text.main import create_app

        settings = _make_settings()
        application = create_app(settings_override=settings)
        application.state.provider_registry = mock_provider_registry
        application.state.task_manager = mock_task_manager
        transport = ASGITransport(app=application)
        async with AsyncClient(transport=transport, base_url="http://test") as c:
            yield c

    @pytest.mark.asyncio
    async def test_endpoint_emits_generation_audit(self, gen_client):
        with structlog.testing.capture_logs() as cap_logs:
            resp = await gen_client.post(
                "/api/v1/generate",
                json={
                    "prompt": "Summarize the clinical transcript.",
                    "provider": "ollama",
                    "model": "test-model",
                    "stream": False,
                },
            )

        assert resp.status_code == 200

        audit_logs = [
            log_line for log_line in cap_logs if log_line.get("event") == "generation.audit"
        ]
        assert (
            len(audit_logs) >= 1
        ), f"Expected generation.audit, got events: {[log_line.get('event') for log_line in cap_logs]}"

        evt = audit_logs[0]
        assert evt["provider"] == "ollama"
        assert evt["status"] == "completed"
        assert evt["prompt_tokens"] == 15
        assert evt["completion_tokens"] == 25
        assert evt["total_tokens"] == 40
        assert evt["latency_ms"] >= 0
        assert evt["finish_reason"] == "stop"
        assert evt.get("error") is None
