"""TASK-1180 PY-3 — a Dramatiq failure is logged once, and never with the actor's args.

Dramatiq renders a message as ``actor(arg, kwarg=value)``. For STT's batch actor
those args are an audio URI, a user id and a consultation id, and the worker's
"Failed to process message" line printed them beside a second traceback of an
error the actor had already logged.
"""

from __future__ import annotations

import io
import json
import logging
from collections.abc import Callable
from typing import Any

import dramatiq
import pytest

from hope_obs import ObservabilityConfig, configure_logging, get_logger, mark_logged

Capture = Callable[[], io.StringIO]

SECRET_ARGS = ("s3://bucket/patient-audio.wav", "user-42")


def _lines(stream: io.StringIO) -> list[dict[str, Any]]:
    return [json.loads(line) for line in stream.getvalue().splitlines() if line]


def _message() -> dramatiq.Message[Any]:
    return dramatiq.Message(
        queue_name="stt_batch",
        actor_name="transcribe_file",
        args=SECRET_ARGS,
        kwargs={"consultation_id": "c-1"},
        options={},
    )


def test_failure_line_carries_no_actor_args(capture_log_output: Capture) -> None:
    configure_logging(ObservabilityConfig(service_name="stt"))
    stream = capture_log_output()

    try:
        raise RuntimeError("boom")
    except RuntimeError:
        logging.getLogger("dramatiq.worker.WorkerThread").error(
            "Failed to process message %s with unhandled exception.", _message(), exc_info=True
        )

    (line,) = _lines(stream)
    rendered = json.dumps(line)
    for secret in (*SECRET_ARGS, "c-1"):
        assert secret not in rendered
    assert "transcribe_file" in line["message"]
    assert line["error"]["type"] == "RuntimeError"


def test_an_error_the_actor_already_logged_is_not_logged_again(
    capture_log_output: Capture,
) -> None:
    configure_logging(ObservabilityConfig(service_name="stt"))
    stream = capture_log_output()

    try:
        try:
            raise RuntimeError("boom")
        except RuntimeError as exc:
            get_logger("stt.batch").exception("stt.batch.unexpected_error")
            mark_logged(exc)
            raise
    except RuntimeError:
        logging.getLogger("dramatiq.worker.WorkerThread").error(
            "Failed to process message %s with unhandled exception.", _message(), exc_info=True
        )

    assert [line["message"] for line in _lines(stream)] == ["stt.batch.unexpected_error"]


def test_an_unlogged_error_still_reaches_the_log(capture_log_output: Capture) -> None:
    configure_logging(ObservabilityConfig(service_name="stt"))
    stream = capture_log_output()

    try:
        raise RuntimeError("boom")
    except RuntimeError:
        logging.getLogger("dramatiq.worker.WorkerThread").error(
            "Failed to process message %s with unhandled exception.", _message(), exc_info=True
        )

    assert len(_lines(stream)) == 1


@pytest.mark.parametrize("value", [None, 1, "x", object()])
def test_mark_logged_tolerates_anything(value: Any) -> None:
    assert mark_logged(value) is value
