"""Shared fixtures for the ``hope_obs`` suite.

Every test runs against a clean process state: no observability environment
variables inherited from the developer's shell or from a sibling test, no
leftover root handlers, and no structlog configuration from a previous
``configure_logging`` call. ``configure_logging`` is deliberately idempotent
(R-3), so without the reset below the second test to call it would silently
assert against the first test's configuration.
"""

from __future__ import annotations

import io
import logging
from collections.abc import Callable, Iterator

import pytest
import structlog

from hope_obs import logging as obs_logging

# Every variable `ObservabilityConfig.from_env` reads, plus the per-service
# overrides the tests exercise. Inherited values would make the precedence
# assertions depend on the machine they run on.
_OBSERVABILITY_ENV = (
    "OTEL_EXPORTER_OTLP_ENDPOINT",
    "OTEL_SERVICE_NAME",
    "OTEL_TRACES_SAMPLER_ARG",
    "DEPLOYMENT_ENVIRONMENT",
    "NODE_ENV",
    "LOG_LEVEL",
    "LOG_FORMAT",
    "STT_LOG_LEVEL",
    "TEXT_LOG_LEVEL",
    "HOPE_STT_V2_LOG_LEVEL",
)


@pytest.fixture(autouse=True)
def clean_observability_env(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in _OBSERVABILITY_ENV:
        monkeypatch.delenv(name, raising=False)


#: Loggers whose level, handlers or propagation ``configure_logging`` /
#: ``apply_log_config`` (or uvicorn's own ``dictConfig`` in a test) changes.
_TOUCHED_LOGGERS = (
    *obs_logging.THIRD_PARTY_LOGGERS,
    "temporalio",
    "temporalio.activity",
    "temporalio.workflow",
    "temporalio.worker._workflow",
    "uvicorn",
    "uvicorn.error",
    "stt",
    "stt.streaming",
    "stt.batch",
    "httpcore.http11",
    "websockets.client",
)


def _reset_touched_loggers() -> None:
    for name in _TOUCHED_LOGGERS:
        touched = logging.getLogger(name)
        touched.handlers.clear()
        touched.propagate = True
        touched.disabled = False
        touched.setLevel(logging.NOTSET)
    logging.getLogger().setLevel(logging.WARNING)
    logging.captureWarnings(False)
    obs_logging._LEVELS = obs_logging._LevelState()


@pytest.fixture(autouse=True)
def reset_logging_state() -> Iterator[None]:
    _reset_touched_loggers()
    root = logging.getLogger()
    preexisting = root.handlers[:]
    for handler in preexisting:
        root.removeHandler(handler)
    obs_logging._SETUP_DONE = False

    yield

    for handler in root.handlers[:]:
        root.removeHandler(handler)
    for handler in preexisting:
        root.addHandler(handler)
    obs_logging._SETUP_DONE = False
    structlog.reset_defaults()
    structlog.contextvars.clear_contextvars()
    _reset_touched_loggers()


@pytest.fixture
def capture_log_output() -> Callable[[], io.StringIO]:
    """Redirect the configured root StreamHandler into an in-memory buffer.

    Call it AFTER ``configure_logging``: the handler is created there and holds
    a reference to whatever ``sys.stdout`` was at that moment, which pytest may
    have already replaced.
    """

    def _attach() -> io.StringIO:
        stream = io.StringIO()
        for handler in logging.getLogger().handlers:
            if isinstance(handler, logging.StreamHandler):
                handler.setStream(stream)
        return stream

    return _attach
