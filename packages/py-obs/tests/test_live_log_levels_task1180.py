"""TASK-1180 C-2 — the platform ``logLevel`` / ``logLevels`` knob, applied live.

Python services read ``{"observability": {"logLevel": ..., "logLevels": {...}}}``
from the gateway's effective-config route on their existing refresh, and hand the
block to ``apply_log_config``. An absent block changes nothing.
"""

from __future__ import annotations

import io
import json
import logging
from collections.abc import Callable
from typing import Any

from hope_obs import ObservabilityConfig, apply_log_config, configure_logging, get_logger

Capture = Callable[[], io.StringIO]


def _messages(stream: io.StringIO) -> list[str]:
    """Messages, without hope_obs's own lifecycle lines."""
    messages = [json.loads(line)["message"] for line in stream.getvalue().splitlines() if line]
    return [message for message in messages if not message.startswith("hope_obs.")]


def _lines(stream: io.StringIO) -> list[dict[str, Any]]:
    return [json.loads(line) for line in stream.getvalue().splitlines() if line]


def _emit_probe_set() -> None:
    get_logger("stt.streaming.vad").debug("stt.streaming.vad.frame")
    get_logger("stt.batch").debug("stt.batch.step")
    get_logger("stt.batch").info("stt.batch.done")
    logging.getLogger("httpx").info("HTTP Request")


def test_log_level_is_applied_live(capture_log_output: Capture) -> None:
    configure_logging(ObservabilityConfig(service_name="stt", log_level="info"))
    stream = capture_log_output()

    apply_log_config({"logLevel": "warn"})
    get_logger("stt.batch").info("stt.batch.hidden")
    get_logger("stt.batch").warning("stt.batch.kept")

    assert _messages(stream) == ["stt.batch.kept"]


def test_log_levels_raise_one_area_only(capture_log_output: Capture) -> None:
    configure_logging(ObservabilityConfig(service_name="stt", log_level="info"))
    stream = capture_log_output()

    apply_log_config({"logLevel": "info", "logLevels": {"stt.streaming": "debug"}})
    _emit_probe_set()

    assert _messages(stream) == ["stt.streaming.vad.frame", "stt.batch.done"]


def test_log_levels_can_raise_a_capped_third_party_logger(capture_log_output: Capture) -> None:
    configure_logging(ObservabilityConfig(service_name="stt", log_level="info"))
    stream = capture_log_output()

    apply_log_config({"logLevel": "info", "logLevels": {"httpx": "info"}})
    logging.getLogger("httpx").info("HTTP Request")

    assert _messages(stream) == ["HTTP Request"]


def test_removing_an_override_restores_the_default(capture_log_output: Capture) -> None:
    configure_logging(ObservabilityConfig(service_name="stt", log_level="info"))
    stream = capture_log_output()

    apply_log_config(
        {"logLevel": "info", "logLevels": {"stt.streaming": "debug", "httpx": "debug"}}
    )
    apply_log_config({"logLevel": "info", "logLevels": {}})
    _emit_probe_set()

    assert _messages(stream) == ["stt.batch.done"]


def test_an_absent_block_changes_nothing(capture_log_output: Capture) -> None:
    configure_logging(ObservabilityConfig(service_name="stt", log_level="info"))
    stream = capture_log_output()

    apply_log_config({"logLevel": "debug", "logLevels": {"stt.streaming": "debug"}})
    apply_log_config(None)
    get_logger("stt.batch").debug("stt.batch.step")

    assert _messages(stream) == ["stt.batch.step"]


def test_an_invalid_level_is_ignored_with_one_warning(capture_log_output: Capture) -> None:
    configure_logging(ObservabilityConfig(service_name="stt", log_level="info"))
    stream = capture_log_output()

    for _ in range(3):  # the refresh runs every TTL; the warning must not repeat
        apply_log_config({"logLevel": "verbose", "logLevels": {"stt.streaming": "LOUD"}})
    get_logger("stt.batch").info("stt.batch.done")
    get_logger("stt.streaming").debug("stt.streaming.hidden")

    lines = _lines(stream)
    warnings = [line for line in lines if line["message"] == "hope_obs.log_config.invalid_level"]
    assert len(warnings) == 2  # one per distinct bad value, never per refresh
    assert {line["level"] for line in warnings} == {"warn"}
    assert [line["message"] for line in lines if line not in warnings] == ["stt.batch.done"]


def test_uppercase_contract_level_is_rejected_like_the_gateway(
    capture_log_output: Capture,
) -> None:
    """The six contract levels are lowercase; ``WARN`` crashed the gateway (TS-1)."""
    configure_logging(ObservabilityConfig(service_name="stt", log_level="info"))
    stream = capture_log_output()
    apply_log_config({"logLevel": "WARN"})
    get_logger("stt.batch").info("stt.batch.done")
    assert "stt.batch.done" in _messages(stream)


def test_a_change_is_announced_once(capture_log_output: Capture) -> None:
    """Operator question: did my level change reach this pod? One line per change only."""
    configure_logging(ObservabilityConfig(service_name="stt", log_level="info"))
    stream = capture_log_output()

    block = {"logLevel": "info", "logLevels": {"stt.streaming": "debug"}}
    for _ in range(3):
        apply_log_config(block)

    applied = [line for line in _lines(stream) if line["message"] == "hope_obs.log_config.applied"]
    assert len(applied) == 1
    assert applied[0]["logLevels"] == {"stt.streaming": "debug"}
    assert applied[0]["level"] == "info"


def test_a_non_mapping_block_is_ignored(capture_log_output: Capture) -> None:
    configure_logging(ObservabilityConfig(service_name="stt", log_level="info"))
    stream = capture_log_output()
    apply_log_config("debug")  # type: ignore[arg-type]
    apply_log_config({"logLevels": ["stt"]})
    get_logger("stt.batch").info("stt.batch.done")
    assert "stt.batch.done" in _messages(stream)
