"""TASK-1180 — every Python log line follows the one log-line contract.

The fixture ``tests/contracts/log-line.fixture.json`` is the source of truth.
``hope_obs.contract.check_log_line`` is the Python port of the TS reference
checker (``tests/contracts/log-line.contract.ts``) and must give the SAME verdict
on every fixture case. The rest of this file renders real lines through
``configure_logging`` and runs that checker over them.
"""

from __future__ import annotations

import io
import json
import logging
import logging.config
import re
import warnings
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
import structlog

from hope_obs import (
    ObservabilityConfig,
    bind_agent_slug,
    bind_request_context,
    configure_logging,
    contract,
    get_logger,
)

Capture = Callable[[], io.StringIO]

FIXTURE_PATH = Path(__file__).resolve().parents[3] / "tests" / "contracts" / "log-line.fixture.json"
FIXTURE: dict[str, Any] = json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))

CONFIG = ObservabilityConfig(
    service_name="hope-stt",
    service_version="2.3.0",
    deployment_environment="dev",
    log_format="json",
)


def _raw_lines(stream: io.StringIO) -> list[str]:
    return [line for line in stream.getvalue().splitlines() if line.strip()]


def _lines(stream: io.StringIO) -> list[dict[str, Any]]:
    return [json.loads(line) for line in _raw_lines(stream)]


def _assert_all_conform(stream: io.StringIO) -> list[dict[str, Any]]:
    raw = _raw_lines(stream)
    assert raw, "nothing was rendered"
    for line in raw:
        assert contract.check_log_line(line) == [], line
    return [json.loads(line) for line in raw]


# --------------------------------------------------------------------------- fixture parity


class TestFixtureParity:
    def test_constants_match_the_fixture(self) -> None:
        assert contract.MAX_LINE_BYTES == FIXTURE["maxLineBytes"]
        assert list(contract.LEVELS) == FIXTURE["levels"]
        assert list(contract.REQUIRED_KEYS) == FIXTURE["requiredKeys"]
        assert list(contract.FORBIDDEN_KEYS) == FIXTURE["forbiddenKeys"]

    @pytest.mark.parametrize("case", FIXTURE["cases"], ids=lambda c: c["name"])
    def test_same_verdict_as_the_ts_checker(self, case: dict[str, Any]) -> None:
        violations = contract.check_log_line(case["line"])
        if case["valid"]:
            assert violations == []
        else:
            assert case["reason"] in violations

    def test_python_specific_parse_differences_are_closed(self) -> None:
        """JSON.parse rejects NaN; a trailing newline is not a valid timestamp end."""
        base = json.loads(FIXTURE["cases"][0]["line"])
        assert "not-json" in contract.check_log_line('{"a": NaN}')
        stamped = dict(base, timestamp="2026-11-12T10:43:56.502Z\n")
        assert "timestamp" in contract.check_log_line(json.dumps(stamped))
        assert "truncated" in contract.check_log_line(json.dumps(dict(base, truncated=1)))


# --------------------------------------------------------------------------- rendered lines


class TestRenderedLinesConform:
    def test_structlog_line(self, capture_log_output: Capture) -> None:
        configure_logging(CONFIG)
        stream = capture_log_output()

        get_logger("stt.session").info("stt.session.started", session="abc", ms=12)

        (line,) = _assert_all_conform(stream)
        assert line["message"] == "stt.session.started"
        assert line["level"] == "info"
        assert line["service"] == "hope-stt"
        assert line["version"] == "2.3.0"
        assert line["env"] == "dev"
        assert line["logger"] == "stt.session"
        assert line["session"] == "abc"
        assert "event" not in line
        assert re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z", line["timestamp"])

    def test_stdlib_line(self, capture_log_output: Capture) -> None:
        configure_logging(CONFIG)
        stream = capture_log_output()

        logging.getLogger("stt.legacy").warning("plain %s", "stdlib")
        logging.getLogger("stt.legacy").critical("about to exit")

        warn, fatal = _assert_all_conform(stream)
        assert warn["message"] == "plain stdlib"
        assert warn["level"] == "warn"
        assert warn["logger"] == "stt.legacy"
        assert fatal["level"] == "fatal"

    def test_structlog_warning_and_critical_spellings(self, capture_log_output: Capture) -> None:
        configure_logging(CONFIG)
        stream = capture_log_output()

        logger = get_logger("stt.x")
        logger.warning("stt.x.warned")
        logger.critical("stt.x.dying")

        assert [line["level"] for line in _assert_all_conform(stream)] == ["warn", "fatal"]

    def test_exception_renders_as_a_structured_error(self, capture_log_output: Capture) -> None:
        configure_logging(CONFIG)
        stream = capture_log_output()

        try:
            raise ValueError("boom")
        except ValueError:
            get_logger("stt.session").exception("stt.session.failed")
            logging.getLogger("thirdparty").exception("third party failed")

        structured, foreign = _assert_all_conform(stream)
        for line in (structured, foreign):
            assert line["level"] == "error"
            assert line["error"]["type"] == "ValueError"
            assert line["error"]["message"] == "boom"
            assert "Traceback" in line["error"]["stack"]
            assert "exception" not in line
            assert "exc_info" not in line

    def test_string_error_field_becomes_a_structured_error(
        self, capture_log_output: Capture
    ) -> None:
        """Hundreds of call sites pass ``error=str(exc)``; the contract needs an object."""
        configure_logging(CONFIG)
        stream = capture_log_output()

        get_logger("stt.x").warning("stt.x.failed", error="upstream 503", error_type="HTTPError")

        (line,) = _assert_all_conform(stream)
        assert line["error"] == {"type": "HTTPError", "message": "upstream 503"}

    def test_no_legacy_snake_case_context_keys(self, capture_log_output: Capture) -> None:
        configure_logging(CONFIG)
        stream = capture_log_output()

        bind_request_context(requestId="req-1", tenantId="tenant-1")
        get_logger("stt.session").info("stt.session.started")
        logging.getLogger("httpx").warning("outbound")

        for line in _assert_all_conform(stream):
            assert line["requestId"] == "req-1"
            assert line["tenantId"] == "tenant-1"
            assert "request_id" not in line
            assert "tenant_id" not in line

    def test_legacy_snake_case_payload_keys_fold_into_the_contract_names(
        self, capture_log_output: Capture
    ) -> None:
        configure_logging(CONFIG)
        stream = capture_log_output()

        get_logger("stt.x").info("stt.x.done", request_id="r-9", tenant_id="t-9", context="c")

        (line,) = _assert_all_conform(stream)
        assert line["requestId"] == "r-9"
        assert line["tenantId"] == "t-9"
        assert line["payload_context"] == "c"

    def test_a_payload_key_never_overwrites_a_line_key(self, capture_log_output: Capture) -> None:
        """PY-5: ``service=`` from a caller used to replace the line's own ``service``."""
        configure_logging(CONFIG)
        stream = capture_log_output()

        get_logger("stt.x").info(
            "stt.x.called", service="tts", level="high", logger="mine", version="v9"
        )

        (line,) = _assert_all_conform(stream)
        assert line["service"] == "hope-stt"
        assert line["payload_service"] == "tts"
        assert line["level"] == "info"
        assert line["payload_level"] == "high"
        assert line["logger"] == "stt.x"
        assert line["payload_logger"] == "mine"
        assert line["version"] == "2.3.0"
        assert line["payload_version"] == "v9"

    def test_agent_slug_is_rendered(self, capture_log_output: Capture) -> None:
        """PY-15: a line written inside an agent's request names the agent."""
        configure_logging(CONFIG)
        stream = capture_log_output()

        bind_agent_slug("guard-default")
        get_logger("guardrail.screen").info("guardrail.screen.done")

        (line,) = _assert_all_conform(stream)
        assert line["agentSlug"] == "guard-default"

    def test_oversize_line_is_capped_and_marked(self, capture_log_output: Capture) -> None:
        """AC-12: a 1 MB field and a deep stack still produce one line within the cap."""
        configure_logging(CONFIG)
        stream = capture_log_output()

        def recurse(depth: int) -> None:
            if depth == 0:
                raise RuntimeError("deep")
            recurse(depth - 1)

        try:
            recurse(300)
        except RuntimeError:
            get_logger("stt.x").exception("stt.x.huge", blob="a" * 1_000_000)

        raw = _raw_lines(stream)
        (line,) = _assert_all_conform(stream)
        assert len(raw[0].encode("utf-8")) <= FIXTURE["maxLineBytes"]
        assert line["truncated"] is True
        assert line["error"]["type"] == "RuntimeError"
        assert line["message"] == "stt.x.huge"

    def test_small_line_is_not_marked_truncated(self, capture_log_output: Capture) -> None:
        configure_logging(CONFIG)
        stream = capture_log_output()
        get_logger("stt.x").info("stt.x.small")
        (line,) = _assert_all_conform(stream)
        assert "truncated" not in line


# --------------------------------------------------------------------------- redaction (PY-4)


class TestRedaction:
    def test_content_keys_are_dropped(self, capture_log_output: Capture) -> None:
        configure_logging(CONFIG)
        stream = capture_log_output()

        get_logger("stt.x").info(
            "stt.x.leak",
            transcript="patient reports chest pain",
            text="clinical",
            body={"a": 1},
            password="hunter2",  # noqa: S106 - the value under test is a fake secret
            nested={"prompt": "summarise", "kept": 1},
        )

        (line,) = _assert_all_conform(stream)
        for key in ("transcript", "text", "body", "password"):
            assert key not in line
        assert line["nested"] == {"kept": 1}
        assert "chest pain" not in json.dumps(line)

    def test_phi_keys_are_masked_and_ids_hashed(self, capture_log_output: Capture) -> None:
        configure_logging(CONFIG)
        stream = capture_log_output()

        get_logger("stt.x").info(
            "stt.x.ids",
            patientId="11111111-2222-3333-4444-555555555555",
            consultation_id="c-1",
            email="jane@example.org",
            phoneNumber="+1 555",
            apiKey="sk-123",
        )

        (line,) = _assert_all_conform(stream)
        assert line["patientId"] != "11111111-2222-3333-4444-555555555555"
        assert re.fullmatch(r"[0-9a-f]{12}", line["patientId"])
        assert re.fullmatch(r"[0-9a-f]{12}", line["consultation_id"])
        assert line["email"] == "[REDACTED]"
        assert line["phoneNumber"] == "[REDACTED]"
        assert line["apiKey"] == "[REDACTED]"

    def test_an_already_hashed_id_is_not_hashed_twice(self, capture_log_output: Capture) -> None:
        """A double hash would break correlation with the gateway's ``redactId`` token."""
        configure_logging(CONFIG)
        stream = capture_log_output()
        get_logger("stt.x").info("stt.x.ids", consultationId="0123456789ab")
        (line,) = _assert_all_conform(stream)
        assert line["consultationId"] == "0123456789ab"

    def test_secrets_inside_strings_are_masked(self, capture_log_output: Capture) -> None:
        configure_logging(CONFIG)
        stream = capture_log_output()

        jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc_DEF-123"
        get_logger("stt.x").info(
            "stt.x.echo",
            detail=f"header Bearer abc.def-ghi and user jane@example.org token {jwt}",
        )
        logging.getLogger("httpx").warning("auth failed for bob@example.org with %s", jwt)

        first, second = _assert_all_conform(stream)
        assert "jane@example.org" not in first["detail"]
        assert "abc.def-ghi" not in first["detail"]
        assert jwt not in first["detail"]
        assert "[REDACTED-EMAIL]" in first["detail"]
        assert "Bearer [REDACTED]" in first["detail"]
        assert "[REDACTED-JWT]" in first["detail"]
        assert "bob@example.org" not in second["message"]
        assert jwt not in second["message"]

    def test_error_message_is_truncated_and_masked(self, capture_log_output: Capture) -> None:
        configure_logging(CONFIG)
        stream = capture_log_output()

        try:
            raise ValueError("x" * 5000 + " jane@example.org")
        except ValueError:
            get_logger("stt.x").exception("stt.x.failed")

        (line,) = _assert_all_conform(stream)
        assert len(line["error"]["message"]) <= contract.MAX_ERROR_MESSAGE_CHARS + 20
        assert "jane@example.org" not in json.dumps(line)

    def test_correlation_ids_are_kept(self, capture_log_output: Capture) -> None:
        configure_logging(CONFIG)
        stream = capture_log_output()
        bind_request_context(requestId="req-1", tenantId="tenant-1", userId="user-1")
        get_logger("stt.x").info("stt.x.done")
        (line,) = _assert_all_conform(stream)
        assert (line["requestId"], line["tenantId"], line["userId"]) == (
            "req-1",
            "tenant-1",
            "user-1",
        )


# --------------------------------------------------------------------------- PY-1 uvicorn bridge


class TestUvicornBridge:
    def test_parent_uvicorn_logger_is_bridged_after_uvicorns_own_config(
        self, capture_log_output: Capture
    ) -> None:
        from uvicorn.config import LOGGING_CONFIG

        logging.config.dictConfig(LOGGING_CONFIG)  # what `uvicorn` does before importing the app
        configure_logging(CONFIG)
        stream = capture_log_output()

        logging.getLogger("uvicorn").info("Started server process [%d]", 42)
        logging.getLogger("uvicorn.error").error("Exception in ASGI application")

        parent, error = _assert_all_conform(stream)
        assert parent["logger"] == "uvicorn"
        assert parent["message"] == "Started server process [42]"
        assert error["logger"] == "uvicorn.error"
        for name in ("uvicorn", "uvicorn.error", "uvicorn.access"):
            assert logging.getLogger(name).handlers == []
            assert logging.getLogger(name).propagate is True

    def test_bridge_is_reapplied_when_uvicorn_configures_after_the_app(
        self, capture_log_output: Capture
    ) -> None:
        """`python -m guardrail.main` builds the app, then `uvicorn.run` re-installs handlers."""
        from uvicorn.config import LOGGING_CONFIG

        configure_logging(CONFIG)
        logging.config.dictConfig(LOGGING_CONFIG)
        configure_logging(CONFIG)  # the app factory runs again on uvicorn's import
        stream = capture_log_output()

        logging.getLogger("uvicorn").info("Started server process [%d]", 42)

        (line,) = _assert_all_conform(stream)
        assert line["logger"] == "uvicorn"


# --------------------------------------------------------------------------- L-2 / PY-11 caps


class TestThirdPartyCaps:
    @pytest.mark.parametrize(
        "name",
        [
            "httpx",
            "httpcore",
            "httpcore.http11",
            "urllib3",
            "websockets.client",
            "botocore",
            "dramatiq",
            "httpx2",
            "temporalio.worker._workflow",
            "temporalio.service",
            "uvicorn.access",
        ],
    )
    def test_third_party_info_and_debug_are_dropped_even_at_debug(
        self, name: str, capture_log_output: Capture
    ) -> None:
        configure_logging(ObservabilityConfig(service_name="stt", log_level="debug"))
        stream = capture_log_output()

        logging.getLogger(name).debug("wire detail")
        logging.getLogger(name).info("HTTP Request: GET http://x?tenantId=1")
        logging.getLogger(name).warning("kept")

        assert [line["message"] for line in _lines(stream)] == ["kept"]

    def test_own_debug_lines_still_follow_log_level(self, capture_log_output: Capture) -> None:
        configure_logging(ObservabilityConfig(service_name="stt", log_level="debug"))
        stream = capture_log_output()
        get_logger("stt.streaming").debug("stt.streaming.frame")
        assert [line["message"] for line in _lines(stream)] == ["stt.streaming.frame"]

    def test_python_warnings_are_captured_as_json(self, capture_log_output: Capture) -> None:
        configure_logging(CONFIG)
        stream = capture_log_output()

        with warnings.catch_warnings():
            warnings.simplefilter("always")
            warnings.warn("deprecated thing", DeprecationWarning, stacklevel=1)

        (line,) = _assert_all_conform(stream)
        assert line["logger"] == "py.warnings"
        assert line["level"] == "warn"

    def test_a_repeated_warning_is_reported_once(self, capture_log_output: Capture) -> None:
        # urllib3 forces `always` on its SecurityWarning family, so an unverified-TLS client
        # wrote one InsecureRequestWarning per request on dev (~500/h from hope-stt). Python's
        # own default is once per location; the contract's noise budget (§4.1) wants the same.
        configure_logging(CONFIG)
        stream = capture_log_output()

        with warnings.catch_warnings():
            warnings.simplefilter("always")
            for _ in range(3):
                warnings.warn("Unverified HTTPS request to host 'store'", UserWarning, stacklevel=1)
            warnings.warn("a different warning", UserWarning, stacklevel=1)

        lines = _assert_all_conform(stream)
        assert [line["logger"] for line in lines] == ["py.warnings", "py.warnings"]
        assert "Unverified HTTPS request" in lines[0]["message"]
        assert "a different warning" in lines[1]["message"]


# --------------------------------------------------------------------------- PY-13 format


class TestLogFormat:
    def test_from_env_reads_log_format(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setenv("LOG_FORMAT", "pretty")
        assert ObservabilityConfig.from_env("stt").log_format == "pretty"
        monkeypatch.setenv("LOG_FORMAT", "JSON")
        assert ObservabilityConfig.from_env("stt").log_format == "json"

    def test_unknown_log_format_falls_back_to_auto(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setenv("LOG_FORMAT", "xml")
        assert ObservabilityConfig.from_env("stt").log_format == ""

    def test_auto_is_json_off_a_tty(self, capture_log_output: Capture) -> None:
        configure_logging(ObservabilityConfig(service_name="stt"))
        stream = capture_log_output()
        get_logger("stt.x").info("stt.x.auto")
        _assert_all_conform(stream)

    def test_pretty_is_readable_text(self, capture_log_output: Capture) -> None:
        configure_logging(ObservabilityConfig(service_name="stt", log_format="pretty"))
        stream = capture_log_output()
        get_logger("stt.x").info("stt.x.pretty", ms=3)
        text = stream.getvalue()
        assert "stt.x.pretty" in text
        assert "ms" in text
        with pytest.raises(json.JSONDecodeError):
            json.loads(text.splitlines()[0])


# --------------------------------------------------------------------------- C-1


def test_service_scoped_log_level_env_is_retired(monkeypatch: pytest.MonkeyPatch) -> None:
    """C-1: ``<SVC>_LOG_LEVEL`` used to shadow the platform ``LOG_LEVEL``."""
    monkeypatch.setenv("LOG_LEVEL", "warn")
    monkeypatch.setenv("STT_LOG_LEVEL", "debug")
    assert ObservabilityConfig.from_env("stt").log_level == "warn"


@pytest.mark.parametrize(
    ("value", "expected"),
    [("warn", logging.WARNING), ("fatal", logging.CRITICAL), ("trace", 5), ("WARNING", 30)],
)
def test_contract_level_spellings_resolve(value: str, expected: int) -> None:
    from hope_obs.logging import resolve_log_level

    assert resolve_log_level(value) == expected


def test_structlog_cache_does_not_hide_lines(capture_log_output: Capture) -> None:
    """A module-level logger cached before configure still renders the contract."""
    early = get_logger("stt.early")
    configure_logging(CONFIG)
    stream = capture_log_output()
    early.info("stt.early.event")
    (line,) = _assert_all_conform(stream)
    assert line["message"] == "stt.early.event"
    structlog.reset_defaults()


def test_a_pydantic_validation_error_never_renders_its_input(capture_log_output: Capture) -> None:
    """PY-2/AC-6: ``str(ValidationError)`` echoes ``input_value`` — clinical text here."""
    from pydantic import BaseModel, ValidationError

    class Incoming(BaseModel):
        age: int
        name: int

    configure_logging(CONFIG)
    stream = capture_log_output()

    clinical = "patient reports crushing chest pain"
    try:
        Incoming.model_validate({"age": clinical, "name": clinical})
    except ValidationError:
        get_logger("nlp.ws").exception("nlp.ws.message_failed")

    (line,) = _assert_all_conform(stream)
    assert clinical not in stream.getvalue()
    assert line["error"]["type"] == "ValidationError"
    assert line["error"]["message"] == "2 validation errors"
    assert "Traceback" in line["error"]["stack"]


def test_stdlib_extra_fields_render_as_fields(capture_log_output: Capture) -> None:
    """A stdlib module logs the contract shape with ``extra=`` instead of an f-string (PY-10)."""
    configure_logging(CONFIG)
    stream = capture_log_output()

    logging.getLogger("stt.storage").info(
        "stt.storage.uploaded",
        extra={"object": "abc123", "sizeBytes": 10, "service": "evil", "color_message": "\x1b[1m"},
    )

    (line,) = _assert_all_conform(stream)
    assert line["message"] == "stt.storage.uploaded"
    assert line["object"] == "abc123"
    assert line["sizeBytes"] == 10
    assert line["service"] == "hope-stt"
    assert line["payload_service"] == "evil"
    assert "color_message" not in line


def test_temporal_activity_and_workflow_loggers_follow_the_service_level(
    capture_log_output: Capture,
) -> None:
    """``temporalio.activity`` / ``.workflow`` carry the harness's OWN lines (through
    temporalio's logger adapters), so they follow ``LOG_LEVEL``; the SDK's internals stay capped."""
    configure_logging(ObservabilityConfig(service_name="harness", log_level="debug"))
    stream = capture_log_output()

    logging.getLogger("temporalio.activity").debug("harness.activity.detail")
    logging.getLogger("temporalio.workflow").info("harness.workflow.step")
    logging.getLogger("temporalio.worker._workflow").info("sdk chatter")

    assert [line["message"] for line in _lines(stream)] == [
        "harness.activity.detail",
        "harness.workflow.step",
    ]
