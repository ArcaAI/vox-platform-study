"""TASK-1180 — one access line per request, and nothing for probes.

Contract §4: one access line per request written at completion, no "request
started" line at info, no lines for probes or scrapes on any path spelling, URLs
as route templates. On dev, guardrail's ``/api/health/ready`` alone was 58% of
its lines because the old exclusion list was exact-match.
"""

from __future__ import annotations

import io
import json
from collections.abc import Callable
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from hope_obs import ObservabilityConfig, configure_observability, contract

Capture = Callable[[], io.StringIO]


def _lines(stream: io.StringIO) -> list[dict[str, Any]]:
    out = []
    for raw in stream.getvalue().splitlines():
        if raw.strip():
            assert contract.check_log_line(raw) == [], raw
            out.append(json.loads(raw))
    return out


def _access(stream: io.StringIO) -> list[dict[str, Any]]:
    return [line for line in _lines(stream) if line["logger"] == "guardrail.access"]


def _app() -> FastAPI:
    app = FastAPI()
    configure_observability(
        app, ObservabilityConfig(service_name="guardrail", deployment_environment="dev")
    )

    @app.get("/api/v1/consultations/{consultation_id}")
    async def get_one(consultation_id: str) -> dict[str, str]:
        return {"ok": consultation_id}

    @app.get("/api/v1/boom")
    async def boom() -> None:
        raise RuntimeError("handler failed with patient text")

    @app.get("/api/v1/teapot", status_code=418)
    async def teapot() -> dict[str, str]:
        return {}

    for path in (
        "/api/health/ready",
        "/api/health/live",
        "/api/v1/health",
        "/health",
        "/api/v1/ready",
        "/live",
        "/metrics",
        "/api/v1/metrics",
        "/healthz",
    ):
        app.add_api_route(path, lambda: {"status": "ok"}, methods=["GET"])
    return app


def test_one_line_per_request_with_the_route_template(capture_log_output: Capture) -> None:
    app = _app()
    stream = capture_log_output()

    with TestClient(app) as client:
        client.get(
            "/api/v1/consultations/abc-123?tenantId=t1",
            headers={"x-request-id": "req-1", "x-tenant-id": "tenant-1"},
        )

    (line,) = _access(stream)
    assert line["message"] == "http.request"
    assert line["level"] == "info"
    assert line["method"] == "GET"
    assert line["route"] == "/api/v1/consultations/{consultation_id}"
    assert line["statusCode"] == 200
    assert isinstance(line["durationMs"], (int, float))
    assert line["requestId"] == "req-1"
    assert line["tenantId"] == "tenant-1"
    assert "abc-123" not in json.dumps(line)
    assert "path" not in line
    assert "request.start" not in stream.getvalue()


def test_a_4xx_is_info(capture_log_output: Capture) -> None:
    app = _app()
    stream = capture_log_output()
    with TestClient(app) as client:
        client.get("/api/v1/teapot")
    (line,) = _access(stream)
    assert (line["statusCode"], line["level"]) == (418, "info")


def test_an_unmatched_path_logs_no_raw_path(capture_log_output: Capture) -> None:
    app = _app()
    stream = capture_log_output()
    with TestClient(app) as client:
        client.get("/api/v1/patients/jane-doe")
    (line,) = _access(stream)
    assert line["statusCode"] == 404
    assert "jane-doe" not in json.dumps(line)


def test_a_5xx_is_warn_and_carries_no_stack(capture_log_output: Capture) -> None:
    """The terminal handler logs the error itself; the access line only records the outcome."""
    app = _app()
    stream = capture_log_output()

    with TestClient(app, raise_server_exceptions=False) as client:
        client.get("/api/v1/boom")

    (line,) = _access(stream)
    assert line["statusCode"] == 500
    assert line["level"] == "warn"
    assert line["errorType"] == "RuntimeError"
    assert "error" not in line
    assert "patient text" not in json.dumps(line)


@pytest.mark.parametrize(
    "path",
    [
        "/api/health/ready",
        "/api/health/live",
        "/api/v1/health",
        "/health",
        "/api/v1/ready",
        "/live",
        "/metrics",
        "/api/v1/metrics",
        "/healthz",
    ],
)
def test_probe_and_scrape_paths_are_silent_under_any_prefix(
    path: str, capture_log_output: Capture
) -> None:
    app = _app()
    stream = capture_log_output()
    with TestClient(app) as client:
        assert client.get(path).status_code == 200
    assert _access(stream) == []


def test_a_route_merely_containing_health_is_still_logged(capture_log_output: Capture) -> None:
    app = _app()

    @app.get("/api/v1/health-records/{record_id}")
    async def records(record_id: str) -> dict[str, str]:
        return {}

    stream = capture_log_output()
    with TestClient(app) as client:
        client.get("/api/v1/health-records/1")
    (line,) = _access(stream)
    assert line["route"] == "/api/v1/health-records/{record_id}"


def test_tenant_id_length_is_bounded(capture_log_output: Capture) -> None:
    """PY-14: an unvalidated header must not put an unbounded value on every line."""
    app = _app()
    stream = capture_log_output()
    with TestClient(app) as client:
        client.get("/api/v1/teapot", headers={"x-tenant-id": "t" * 5000})
    (line,) = _access(stream)
    assert len(line["tenantId"]) <= 64
