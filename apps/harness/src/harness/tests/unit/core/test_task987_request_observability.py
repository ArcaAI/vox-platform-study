"""TASK-987 R-4 — request-context + access-log, newly gained by harness (F-05/F-06/F-07).

Before this ticket harness had no `api/middleware` directory at all: no
request id, no echoed `X-Request-ID`, no access log with latency, and no
`tenant_id` binding anywhere in the fleet (finding F-07 — guardrail decisions
the platform requires to be attributable were not attributable in ANY
service's logs). `create_app()` now installs `hope_obs`'s
`RequestContextMiddleware` + `AccessLogMiddleware` via `configure_observability`.

This suite proves harness's INTEGRATION of those middlewares — that
`create_app` actually wires them and a real request through the ASGI app
produces the expected header + log line — not the middlewares' own unit
behaviour (header-replace-not-append, contextvar leak on the exception path,
etc.), which is `packages/py-obs/tests`' job.

Log assertions use a dedicated root-logger handler rather than capturing
stdout: `hope_obs.logging.configure_logging` binds its `StreamHandler` to
whatever `sys.stdout` object exists at import time (module collection, before
any per-test capture fixture is active), and `structlog.stdlib
.ProcessorFormatter` is explicitly designed to let a SECOND handler render
the same `LogRecord` independently — the supported way to observe output
under test, not an OS-fd capture race.
"""

from __future__ import annotations

import json
import logging
from collections.abc import Iterator
from contextlib import contextmanager

import pytest
import structlog

from harness.core.config import Settings
from harness.main import create_app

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


class _JSONLineCollector(logging.Handler):
    """Renders every record through the same JSON shape `hope_obs` installs,
    independent of whatever handler(s) are already on the root logger."""

    def __init__(self) -> None:
        super().__init__()
        self.records: list[dict] = []
        self.setFormatter(
            structlog.stdlib.ProcessorFormatter(
                processors=[
                    structlog.stdlib.ProcessorFormatter.remove_processors_meta,
                    structlog.processors.JSONRenderer(),
                ]
            )
        )

    def emit(self, record: logging.LogRecord) -> None:
        try:
            self.records.append(json.loads(self.format(record)))
        except Exception:  # noqa: BLE001 - a malformed record must not break the test harness
            pass


@pytest.fixture
def json_log_lines() -> Iterator[list[dict]]:
    """Every JSON log record emitted while this fixture is active."""
    collector = _JSONLineCollector()
    root = logging.getLogger()
    root.addHandler(collector)
    try:
        yield collector.records
    finally:
        root.removeHandler(collector)


class TestServiceComesUpWithAnUnreachableCollector:
    @pytest.mark.asyncio
    async def test_health_still_serves_with_unroutable_endpoint(self) -> None:
        """The service must come up even when the collector is unreachable — the
        same fail-safe posture `harness.main.lifespan` already has for Temporal
        (rule 06: "the FastAPI app must come up even when Temporal is down").
        An OTLP endpoint pointing nowhere must never cost harness its boot or
        its `/health` route.
        """
        from httpx import ASGITransport, AsyncClient

        settings = Settings(
            host="127.0.0.1",
            port=5099,
            otel_enabled=False,
            otel_exporter_endpoint="http://127.0.0.1:1",
        )
        app = create_app(settings_override=settings)

        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            resp = await client.get(_NON_PROBE_PATH)

        assert resp.status_code in _UNROUTED_STATUSES  # see _UNROUTED_STATUSES
        # An unroutable endpoint is a RUNTIME export failure (lazy gRPC connect),
        # not a configuration failure — tracing stays "on" (R-2).
        assert app.state.tracer_provider is not None


class TestRequestIdHeader:
    @pytest.mark.asyncio
    async def test_inbound_request_id_is_echoed_unchanged(self, async_client) -> None:
        resp = await async_client.get(
            _NON_PROBE_PATH, headers={"X-Request-ID": "test-request-id-123"}
        )

        assert resp.headers.get_list("x-request-id") == ["test-request-id-123"]

    @pytest.mark.asyncio
    async def test_request_id_generated_when_absent(self, async_client) -> None:
        resp = await async_client.get(_NON_PROBE_PATH)

        assert resp.headers.get("x-request-id")


@contextmanager
def _hope_log_level(level: int) -> Iterator[None]:
    """Pin `hope_obs`'s root level for the block, then put the previous level back.

    `configure_logging` reads LOG_LEVEL only on the first call in a process and every later
    call re-applies that stored level, so setting the env var alone is not enough. Only the
    level is touched: resetting structlog would strand other tests' cached loggers.
    """
    import hope_obs.logging as _hope_logging

    levels = _hope_logging._LEVELS
    saved = (levels.bootstrap, levels.root)
    levels.bootstrap = levels.root = level
    _hope_logging._apply_levels()
    try:
        yield
    finally:
        levels.bootstrap, levels.root = saved
        _hope_logging._apply_levels()


class TestAccessLogLine:
    @pytest.fixture(autouse=True)
    def _isolated_logging(self, monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
        # These tests assert on INFO `http.request` lines. CI sets LOG_LEVEL=error globally
        # (.gitlab-ci.yml), which dropped every one of them there while the suite stayed
        # green locally, so pin the level they test (as apps/stt's observability tests do).
        monkeypatch.setenv("LOG_LEVEL", "info")
        with _hope_log_level(logging.INFO):
            yield

    @pytest.mark.asyncio
    async def test_request_complete_carries_request_id_and_duration(
        self, async_client, json_log_lines: list[dict]
    ) -> None:
        resp = await async_client.get(_NON_PROBE_PATH, headers={"X-Request-ID": "req-fixture-abc"})
        assert resp.status_code in _UNROUTED_STATUSES  # see _UNROUTED_STATUSES

        complete_lines = [r for r in json_log_lines if r.get("message") == "http.request"]

        assert complete_lines, f"no http.request line found: {json_log_lines!r}"
        record = complete_lines[-1]
        assert record["requestId"] == "req-fixture-abc"
        assert "durationMs" in record
        # TASK-1180: the route TEMPLATE, never the raw path; an unrouted path has none.
        assert record["route"] == "<unmatched>"
        # No X-Tenant-Id sent on this request — absent is absent, never invented.
        assert "tenantId" not in record

    @pytest.mark.asyncio
    async def test_tenant_id_appears_on_the_line_when_header_present(
        self, async_client, json_log_lines: list[dict]
    ) -> None:
        await async_client.get(
            _NON_PROBE_PATH,
            headers={"X-Request-ID": "req-tenant-check", "X-Tenant-Id": "tenant-abc-123"},
        )

        complete_lines = [r for r in json_log_lines if r.get("message") == "http.request"]

        assert complete_lines
        assert complete_lines[-1]["tenantId"] == "tenant-abc-123"

    @pytest.mark.asyncio
    async def test_log_lines_carry_no_clinical_content(
        self, async_client, json_log_lines: list[dict]
    ) -> None:
        """A cheap regression tripwire, not a substitute for the PHI guardrails
        doc: the health endpoint takes no clinical input, so nothing resembling
        a note/transcript field should ever appear on its access log line.
        """
        await async_client.get(_NON_PROBE_PATH)

        complete_lines = [r for r in json_log_lines if r.get("message") == "http.request"]

        assert complete_lines
        for forbidden_key in ("transcript", "note", "summary", "prompt", "completion"):
            assert forbidden_key not in complete_lines[-1]
