"""Structured logging for the HOPE Python services (TASK-987 R-3, TASK-1180).

One chain, two entrances. structlog loggers and stdlib loggers both render
through the SAME processor chain to one JSON object per line on stdout, so a
``httpx``, ``uvicorn`` or ``transformers`` record is as queryable in Loki as a
line the service wrote itself (finding F-05).

Every line follows the log-line contract
(``docs/operations/observability/log-line-contract.md``; machine half
``tests/contracts/log-line.fixture.json``):

* keys ``timestamp`` (ISO UTC, ms, ``Z``), ``level`` (``trace`` … ``fatal``),
  ``message``, ``service``, ``version``, ``env``, ``logger``; ``traceId`` /
  ``spanId`` inside a span; ``requestId`` / ``tenantId`` / ``agentSlug`` when
  bound; ``error: {type, message, stack}`` on an exception;
* a payload key that collides with a line key is renamed ``payload_<key>``, so a
  caller's ``service=`` can never overwrite the line's own ``service``;
* PHI and credentials are redacted (``hope_obs.redaction``) and a line is at
  most 16 384 bytes — long strings and the stack are cut first, then the line is
  marked ``truncated: true``.

Logs leave the process on **stdout only**. The node agent tails the pod and
forwards to the OTel Collector; there is deliberately no ``LoggerProvider`` and
no ``OTLPLogExporter`` here (finding F-10).

Levels: ``LOG_LEVEL`` is the bootstrap level. Third-party wire loggers are
capped at ``warn`` whatever ``LOG_LEVEL`` says (contract §4.7). The platform
``logLevel`` / ``logLevels`` settings are applied live by ``apply_log_config``.

Event names are ``<service>.<area>.<event>``: a stable snake_case literal, with
every variable as a field. ``logger.info("stt.session.started",
session=redact_id(sid), ms=12)`` — never an f-string, which turns a groupable
event into a million distinct ones.
"""

from __future__ import annotations

import json
import logging
import sys
import time
import traceback
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any, TextIO, TypeVar, cast

import structlog
from opentelemetry import trace
from structlog.typing import EventDict, Processor, WrappedLogger

from hope_obs import contract
from hope_obs.config import ObservabilityConfig
from hope_obs.redaction import TRUNCATION_MARK, redact_event_dict, redact_string

# Guard for R-3's idempotence requirement. A second call — from a test, from a
# worker re-entry, from a service that configures logging early and then calls
# `configure_observability` — must not add a second root handler and double
# every line.
_SETUP_DONE = False

_FALLBACK_LEVEL = logging.INFO
TRACE_LEVEL = contract.LEVEL_NUMBERS["trace"]

#: Third-party loggers capped at ``warn`` regardless of ``LOG_LEVEL`` (contract
#: §4.7, L-2/PY-11). On dev, ``websockets.client`` + ``httpcore`` debug was 72% of
#: STT's lines, and httpx INFO logged every outbound URL with its query string.
#: Only a ``logLevels`` override raises one.
THIRD_PARTY_LOGGERS: tuple[str, ...] = (
    "httpx",
    # The httpx successor some providers ship under its own logger name; on dev it wrote
    # one INFO line per LM Studio `/v1/models` call from hope-text (~770/h).
    "httpx2",
    "httpcore",
    "urllib3",
    "websockets",
    "botocore",
    "dramatiq",
    # temporalio's SDK internals. NOT the `temporalio` parent: `temporalio.activity`
    # and `temporalio.workflow` are the loggers under `activity.logger` /
    # `workflow.logger`, which carry the harness's OWN lines, so they follow the
    # service level like any other application logger.
    "temporalio.worker",
    "temporalio.service",
    "temporalio.client",
    "temporalio.bridge",
    "temporalio.runtime",
    "temporalio.nexus",
    "temporalio.contrib",
    "temporalio.testing",
    "uvicorn.access",
)
THIRD_PARTY_LEVEL = logging.WARNING

#: uvicorn installs a plain-text handler on ``uvicorn`` and ``uvicorn.access``
#: with propagation off (PY-1). All three are bridged into the root chain.
_UVICORN_LOGGERS: tuple[str, ...] = ("uvicorn", "uvicorn.error", "uvicorn.access")

#: Keys the LINE owns. A payload key with one of these names is renamed
#: ``payload_<key>`` before the line's own value is stamped (PY-5).
LINE_KEYS = frozenset(
    {
        "timestamp",
        "level",
        "message",
        "service",
        "version",
        "env",
        "logger",
        "traceId",
        "spanId",
        "truncated",
    }
)

#: Legacy snake_case context keys fold into the contract's camelCase names.
_LEGACY_CONTEXT_KEYS: dict[str, str] = {"request_id": "requestId", "tenant_id": "tenantId"}
#: Other legacy keys keep their value under a non-forbidden name.
_LEGACY_RENAMED_KEYS: tuple[str, ...] = ("context", "msg", "severity", "timestampMs")

_METHOD_LEVELS: dict[str, str] = {
    "trace": "trace",
    "debug": "debug",
    "info": "info",
    "msg": "info",
    "warn": "warn",
    "warning": "warn",
    "error": "error",
    "exception": "error",
    "critical": "fatal",
    "fatal": "fatal",
}

#: Stack kept (characters, from the END — Python puts the raise site last) and
#: string length allowed, per shrinking round of an oversize line.
_SHRINK_ROUNDS: tuple[tuple[int | None, int], ...] = (
    (None, 8192),
    (2048, 4096),
    (512, 1024),
    (128, 256),
)
_SHRINK_LIST_ITEMS = 32
_STACK_TRUNCATION_MARK = "[truncated]…"
_MINIMAL_KEYS: tuple[str, ...] = (
    *contract.REQUIRED_KEYS,
    "traceId",
    "spanId",
    "requestId",
    "tenantId",
    "userId",
    "agentSlug",
)

_LOGGED_ATTR = "_hope_obs_logged"

E = TypeVar("E")


def contract_level_name(levelno: int) -> str:
    """A stdlib level number as one of the six contract levels."""
    if levelno >= logging.CRITICAL:
        return "fatal"
    if levelno >= logging.ERROR:
        return "error"
    if levelno >= logging.WARNING:
        return "warn"
    if levelno >= logging.INFO:
        return "info"
    if levelno >= logging.DEBUG:
        return "debug"
    return "trace"


def _record(event_dict: EventDict) -> logging.LogRecord | None:
    record = event_dict.get("_record")
    return record if isinstance(record, logging.LogRecord) else None


#: Attributes every ``LogRecord`` has; anything else on a record came from ``extra=``.
_STANDARD_RECORD_ATTRS = frozenset(logging.makeLogRecord({}).__dict__) | {"message", "asctime"}
#: ``extra`` keys third-party libraries add that are not fields (uvicorn's ANSI copy).
_IGNORED_EXTRAS = frozenset({"color_message"})


def _add_record_extras(
    _logger: WrappedLogger, _method_name: str, event_dict: EventDict
) -> EventDict:
    """A stdlib record's ``extra=`` keys become fields, so a stdlib module can log the
    contract shape — ``logger.info("stt.storage.uploaded", extra={"object": ref})`` —
    instead of formatting values into its message (PY-10)."""
    record = _record(event_dict)
    if record is None:
        return event_dict
    for key, value in record.__dict__.items():
        if key in _STANDARD_RECORD_ATTRS or key in _IGNORED_EXTRAS or key.startswith("_"):
            continue
        event_dict.setdefault(key, value)
    return event_dict


def _protect_line_keys(
    _logger: WrappedLogger, _method_name: str, event_dict: EventDict
) -> EventDict:
    """Move payload keys off the names the line owns, and off the legacy names."""
    for key in [key for key in event_dict if key in LINE_KEYS]:
        event_dict[f"payload_{key}"] = event_dict.pop(key)
    for snake, camel in _LEGACY_CONTEXT_KEYS.items():
        if snake in event_dict:
            value = event_dict.pop(snake)
            event_dict.setdefault(camel, value)
    for key in _LEGACY_RENAMED_KEYS:
        if key in event_dict:
            event_dict[f"payload_{key}"] = event_dict.pop(key)
    return event_dict


def _add_logger_name(logger: WrappedLogger, _method_name: str, event_dict: EventDict) -> EventDict:
    record = _record(event_dict)
    name = record.name if record is not None else getattr(logger, "name", None)
    event_dict["logger"] = name or "root"
    return event_dict


def _add_level(_logger: WrappedLogger, method_name: str, event_dict: EventDict) -> EventDict:
    record = _record(event_dict)
    event_dict["level"] = (
        contract_level_name(record.levelno)
        if record is not None
        else _METHOD_LEVELS.get(method_name, "info")
    )
    return event_dict


def _add_timestamp(_logger: WrappedLogger, _method_name: str, event_dict: EventDict) -> EventDict:
    """ISO-8601 UTC with millisecond precision and a ``Z``."""
    record = _record(event_dict)
    moment = datetime.fromtimestamp(record.created if record else time.time(), UTC)
    event_dict["timestamp"] = (
        f"{moment.strftime('%Y-%m-%dT%H:%M:%S')}.{moment.microsecond // 1000:03d}Z"
    )
    return event_dict


def _exc_tuple(exc_info: Any) -> tuple[type[BaseException], BaseException, Any] | None:
    if exc_info is None or exc_info is False:
        return None
    if isinstance(exc_info, BaseException):
        return type(exc_info), exc_info, exc_info.__traceback__
    if isinstance(exc_info, tuple) and len(exc_info) == 3 and exc_info[1] is not None:
        return cast("tuple[type[BaseException], BaseException, Any]", exc_info)
    current = sys.exc_info()
    if current[1] is None:
        return None
    return cast("tuple[type[BaseException], BaseException, Any]", current)


def _safe_str(value: object) -> str:
    try:
        return str(value)
    except Exception:  # noqa: BLE001 - an unprintable exception must not lose the line
        return f"<unprintable {type(value).__name__}>"


def _is_validation_error(value: BaseException) -> bool:
    """A pydantic ``ValidationError``, without importing pydantic (a worker may not have it)."""
    return type(value).__module__.startswith(("pydantic", "pydantic_core")) and callable(
        getattr(value, "error_count", None)
    )


def _exception_message_and_stack(
    exc_type: type[BaseException], value: BaseException, tb: Any
) -> tuple[str, str]:
    """The exception's message and stack, safe for a log line.

    A pydantic ``ValidationError``'s text echoes every ``input_value`` — request
    bodies, i.e. clinical text on this platform (PY-2). Its message becomes the
    error count, and its stack keeps the frames with that same safe last line.
    """
    if _is_validation_error(value):
        try:
            count = int(value.error_count())  # type: ignore[attr-defined]
        except Exception:  # noqa: BLE001 - fall back to a count-free message
            count = 0
        message = f"{count} validation error{'' if count == 1 else 's'}"
        frames = "".join(traceback.format_tb(tb)) if tb is not None else ""
        return (
            message,
            f"Traceback (most recent call last):\n{frames}{exc_type.__name__}: {message}\n",
        )
    return _safe_str(value), "".join(traceback.format_exception(exc_type, value, tb))


def _is_error_object(value: object) -> bool:
    return isinstance(value, Mapping) and isinstance(value.get("type"), str)


def _render_error(_logger: WrappedLogger, _method_name: str, event_dict: EventDict) -> EventDict:
    """``exc_info`` → ``error: {type, message, stack}``; a bare ``error=`` → an object too.

    Many call sites pass ``error=str(exc)`` (often beside ``error_type=``). The
    contract needs an object with a ``type``, so a non-object ``error`` becomes
    ``{"type": <error_type or the exception class or "Error">, "message": ...}``.
    """
    exc = _exc_tuple(event_dict.pop("exc_info", None))
    if exc is not None:
        exc_type, value, tb = exc
        message, stack = _exception_message_and_stack(exc_type, value, tb)
        prior = event_dict.pop("error", None)
        if prior is not None and not _is_error_object(prior) and _safe_str(prior) != message:
            event_dict["payload_error"] = prior
        event_dict["error"] = {"type": exc_type.__name__, "message": message, "stack": stack}
    elif "error" in event_dict and not _is_error_object(event_dict["error"]):
        raw = event_dict["error"]
        if isinstance(raw, BaseException):
            message, _stack = _exception_message_and_stack(type(raw), raw, None)
            event_dict["error"] = {"type": type(raw).__name__, "message": message}
        else:
            error_type = event_dict.get("error_type")
            event_dict["error"] = {
                "type": error_type if isinstance(error_type, str) and error_type else "Error",
                "message": raw if isinstance(raw, str) else _safe_str(raw),
            }
    return event_dict


def _add_otel_context(
    _logger: WrappedLogger, _method_name: str, event_dict: EventDict
) -> EventDict:
    """Stamp ``traceId``/``spanId`` when a span is active, nothing when not.

    Absent keys rather than ``"0"``/``None`` placeholders: a line with no trace
    id is a line that ran outside a trace, and Grafana's derived-field join
    should not be offered an id that leads nowhere.

    Never raises — a telemetry failure must not lose a log line.
    """
    try:
        span = trace.get_current_span()
        context = span.get_span_context() if span is not None else None
        if context is None or not context.is_valid:
            return event_dict
        event_dict["traceId"] = format(context.trace_id, "032x")
        event_dict["spanId"] = format(context.span_id, "016x")
    except Exception:  # noqa: S110, BLE001 - a log line is never lost to telemetry
        # Deliberately silent: logging from inside a log processor is how a
        # recursion loop starts, and a missing trace id is not worth one.
        pass
    return event_dict


def _resource_stamp(config: ObservabilityConfig) -> Processor:
    """``service``/``version``/``env`` from the config. The line's own values always win."""
    service = config.service_name or "unknown"
    version = config.service_version or "unknown"
    env = config.deployment_environment or "unknown"

    def stamp(_logger: WrappedLogger, _method_name: str, event_dict: EventDict) -> EventDict:
        event_dict["service"] = service
        event_dict["version"] = version
        event_dict["env"] = env
        return event_dict

    return stamp


def _event_to_message(
    _logger: WrappedLogger, _method_name: str, event_dict: EventDict
) -> EventDict:
    """structlog's ``event`` is the contract's ``message``; it is never empty."""
    event = event_dict.pop("event", None)
    text = event if isinstance(event, str) else ("" if event is None else _safe_str(event))
    event_dict["message"] = text or "-"
    return event_dict


def _precap(value: Any, depth: int, cut: list[bool]) -> Any:
    if isinstance(value, str):
        if len(value) <= contract.MAX_LINE_BYTES:
            return value
        cut[0] = True
        return value[: contract.MAX_LINE_BYTES] + TRUNCATION_MARK
    if depth >= 4:
        return value
    if isinstance(value, Mapping):
        return {key: _precap(item, depth + 1, cut) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_precap(item, depth + 1, cut) for item in value]
    return value


def _cut_oversize_strings(
    _logger: WrappedLogger, _method_name: str, event_dict: EventDict
) -> EventDict:
    """Cut any string that alone exceeds the line cap BEFORE redaction scans it.

    It could never be rendered whole anyway, and pattern-scanning a 1 MB field on
    every call is a cost the log path must not pay. Marks the line ``truncated``.
    """
    cut = [False]
    for key in list(event_dict):
        if not key.startswith("_"):
            event_dict[key] = _precap(event_dict[key], 0, cut)
    if cut[0]:
        event_dict["truncated"] = True
    return event_dict


def _redact(_logger: WrappedLogger, _method_name: str, event_dict: EventDict) -> EventDict:
    return redact_event_dict(cast("dict[str, Any]", event_dict))


def _shared_processors(config: ObservabilityConfig) -> list[Processor]:
    """The chain both entrances run, in order.

    ``merge_contextvars`` first so bound request context is present for
    everything after it; the line-key guard BEFORE anything stamps a line key;
    redaction last, so it sees the final shape. The renderer is added by the
    caller, because the structlog and stdlib entrances terminate differently.
    """
    return [
        structlog.contextvars.merge_contextvars,
        _add_record_extras,
        _protect_line_keys,
        _add_logger_name,
        _add_level,
        structlog.stdlib.PositionalArgumentsFormatter(),
        _add_timestamp,
        structlog.processors.StackInfoRenderer(),
        _render_error,
        _add_otel_context,
        _resource_stamp(config),
        _event_to_message,
        _cut_oversize_strings,
        _redact,
    ]


# --------------------------------------------------------------------------- rendering


def _json_default(value: object) -> str:
    return redact_string(repr(value))


def _stringify_keys(value: Any) -> Any:
    if isinstance(value, Mapping):
        return {str(key): _stringify_keys(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_stringify_keys(item) for item in value]
    return value


def _dumps(event_dict: Mapping[str, Any]) -> str:
    # ensure_ascii: the line is pure ASCII, so its length IS its byte size.
    try:
        return json.dumps(event_dict, default=_json_default, separators=(",", ":"))
    except (TypeError, ValueError):
        return json.dumps(_stringify_keys(event_dict), default=_json_default, separators=(",", ":"))


def _cap(value: Any, string_limit: int | None) -> Any:
    if isinstance(value, str):
        if string_limit is None or len(value) <= string_limit:
            return value
        return value[:string_limit] + TRUNCATION_MARK
    if string_limit is None:
        return value
    if isinstance(value, Mapping):
        return {key: _cap(item, string_limit) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        items = [_cap(item, string_limit) for item in value[:_SHRINK_LIST_ITEMS]]
        if len(value) > _SHRINK_LIST_ITEMS:
            items.append(TRUNCATION_MARK)
        return items
    return value


def _cap_stack(error: Any, stack_limit: int) -> Any:
    if not isinstance(error, Mapping):
        return error
    stack = error.get("stack")
    if not isinstance(stack, str) or len(stack) <= stack_limit:
        return error
    return {**error, "stack": _STACK_TRUNCATION_MARK + stack[-stack_limit:]}


def render_line(event_dict: Mapping[str, Any]) -> str:
    """One contract line, at most ``MAX_LINE_BYTES`` (contract §2, CP-4).

    A line over the cap is shrunk in rounds — the stack first, then every long
    string — and marked ``truncated: true``. If no round fits (a payload of
    thousands of small keys), only the required keys, the correlation ids and the
    error type are kept.
    """
    line = _dumps(event_dict)
    if len(line) <= contract.MAX_LINE_BYTES:
        return line

    work: dict[str, Any] = {**event_dict, "truncated": True}
    for string_limit, stack_limit in _SHRINK_ROUNDS:
        work = {
            key: _cap(_cap_stack(value, stack_limit) if key == "error" else value, string_limit)
            for key, value in work.items()
        }
        line = _dumps(work)
        if len(line) <= contract.MAX_LINE_BYTES:
            return line

    minimal: dict[str, Any] = {key: work[key] for key in _MINIMAL_KEYS if key in work}
    error = work.get("error")
    if isinstance(error, Mapping):
        minimal["error"] = {"type": _safe_str(error.get("type"))}
    minimal["truncated"] = True
    return _dumps(_cap(minimal, 128))


def _contract_json_renderer(
    _logger: WrappedLogger, _method_name: str, event_dict: EventDict
) -> str:
    return render_line(event_dict)


def _resolve_format(config: ObservabilityConfig, stream: TextIO) -> str:
    """``json`` or ``pretty``. Unset means pretty on a TTY and json otherwise (PY-13)."""
    if config.log_format in ("json", "pretty"):
        return config.log_format
    try:
        return "pretty" if stream.isatty() else "json"
    except Exception:  # noqa: BLE001 - a stream without isatty is not a terminal
        return "json"


# --------------------------------------------------------------------------- third-party lines


def mark_logged(exc: E) -> E:
    """Mark an exception as already logged, so a job runner's failure line is not a second copy.

    Contract §4.1: one line per event. An actor that logs its own failure (with
    its job context) and re-raises for the broker's retry marks the exception;
    Dramatiq's "Failed to process message" line for it is then dropped. Returns
    ``exc`` so the call reads ``raise mark_logged(exc)``. Never raises.
    """
    if isinstance(exc, BaseException):
        try:
            setattr(exc, _LOGGED_ATTR, True)
        except Exception:  # noqa: BLE001, S110 - a frozen exception just stays unmarked
            pass
    return exc


def _dramatiq_safe_arg(value: object) -> object:
    """A Dramatiq message as ``actor(...)``: its args are audio URIs and patient ids (PY-3)."""
    if type(value).__module__.startswith("dramatiq") and hasattr(value, "message_id"):
        return f"{getattr(value, 'actor_name', 'message')}(...)"
    return value


class _ThirdPartyRecordFilter(logging.Filter):
    """Strip Dramatiq message args, and drop its failure line for an already-logged error."""

    def filter(self, record: logging.LogRecord) -> bool:
        if not record.name.startswith("dramatiq"):
            return True
        if record.exc_info and getattr(record.exc_info[1], _LOGGED_ATTR, False):
            return False
        if isinstance(record.args, tuple):
            record.args = tuple(_dramatiq_safe_arg(arg) for arg in record.args)
        elif isinstance(record.args, Mapping):
            record.args = {key: _dramatiq_safe_arg(arg) for key, arg in record.args.items()}
        return True


_WARNINGS_REMEMBERED = 512


class _WarningOnceFilter(logging.Filter):
    """Report each distinct captured ``warnings.warn`` text once per process.

    Python's own default is once per location, but libraries can force ``always`` — urllib3 does
    for its SecurityWarning family, which made one InsecureRequestWarning line per request. The
    contract's noise budget (§4.1) is one line per event, so a repeat is dropped here. Bounded:
    past the cap the set is cleared, which can only cost one repeated line per warning.
    """

    def __init__(self) -> None:
        super().__init__()
        self._seen: set[str] = set()

    def filter(self, record: logging.LogRecord) -> bool:
        if record.name != "py.warnings":
            return True
        text = record.getMessage()
        if text in self._seen:
            return False
        if len(self._seen) >= _WARNINGS_REMEMBERED:
            self._seen.clear()
        self._seen.add(text)
        return True


# --------------------------------------------------------------------------- levels


def resolve_log_level(value: str) -> int:
    """Accept a contract level (``warn``), a stdlib name (``WARNING``) or a number (``30``).

    An unrecognised value falls back to INFO rather than raising: a typo in
    ``LOG_LEVEL`` must not stop a service from starting.
    """
    text = str(value).strip()
    if text.isdigit():
        return int(text)
    if text.lower() in contract.LEVEL_NUMBERS:
        return contract.LEVEL_NUMBERS[text.lower()]
    named = logging.getLevelName(text.upper())
    return named if isinstance(named, int) else _FALLBACK_LEVEL


@dataclass
class _LevelState:
    """What ``apply_log_config`` last applied, so a refresh can undo a removed override."""

    bootstrap: int = _FALLBACK_LEVEL
    root: int = _FALLBACK_LEVEL
    overrides: dict[str, int] = field(default_factory=dict)
    applied_prefixes: set[str] = field(default_factory=set)
    warned: set[tuple[str, str]] = field(default_factory=set)


_LEVELS = _LevelState()


def _apply_levels() -> None:
    logging.getLogger().setLevel(_LEVELS.root)
    for prefix in _LEVELS.applied_prefixes - set(_LEVELS.overrides):
        logging.getLogger(prefix).setLevel(logging.NOTSET)
    for name in THIRD_PARTY_LOGGERS:
        logging.getLogger(name).setLevel(THIRD_PARTY_LEVEL)
    for prefix, level in _LEVELS.overrides.items():
        logging.getLogger(prefix).setLevel(level)
    _LEVELS.applied_prefixes = set(_LEVELS.overrides)


def _bridge_uvicorn() -> None:
    """Route every uvicorn record through the root chain (PY-1).

    uvicorn's ``LOGGING_CONFIG`` gives ``uvicorn`` and ``uvicorn.access`` a
    plain-text handler with propagation off, and ``uvicorn.error`` propagates
    into ``uvicorn``. Bridging only ``uvicorn.error`` left startup lines and
    "Exception in ASGI application" tracebacks in plain text. Re-applied on every
    ``configure_logging`` call, because ``python -m <svc>.main`` builds the app
    before ``uvicorn.run`` installs its config, then imports the app again.
    """
    for name in _UVICORN_LOGGERS:
        uvicorn_logger = logging.getLogger(name)
        uvicorn_logger.handlers.clear()
        uvicorn_logger.propagate = True


def _warn_invalid(setting: str, value: object) -> None:
    key = (setting, repr(value))
    if key in _LEVELS.warned:
        return
    _LEVELS.warned.add(key)
    get_logger("hope_obs.log_config").warning(
        "hope_obs.log_config.invalid_level",
        setting=setting,
        value=_safe_str(value)[:64],
        allowed=list(contract.LEVELS),
    )


def _level_or_none(setting: str, value: object) -> int | None:
    if isinstance(value, str) and value in contract.LEVEL_NUMBERS:
        return contract.LEVEL_NUMBERS[value]
    _warn_invalid(setting, value)
    return None


def apply_log_config(block: object) -> None:
    """Apply the platform ``observability`` block live (C-2). Never raises.

    ``block`` is ``{"logLevel": "info", "logLevels": {"stt.streaming": "debug"}}``
    from the gateway's effective-config route. ``None`` (the block is absent)
    changes nothing. Inside a block, an absent ``logLevel`` means the bootstrap
    ``LOG_LEVEL`` and an absent ``logLevels`` means no overrides, so removing an
    override in the platform setting removes it here on the next refresh.

    Levels are validated against the six contract levels; an invalid one is
    ignored with ONE ``warn`` per distinct value, not one per refresh. A
    ``logLevels`` key is a logger-name prefix, and is the only way to raise a
    capped third-party logger.
    """
    if block is None:
        return
    if not isinstance(block, Mapping):
        _warn_invalid("observability", block)
        return

    root = _LEVELS.root
    raw_level = block.get("logLevel")
    if raw_level is None:
        root = _LEVELS.bootstrap
    elif (level := _level_or_none("logLevel", raw_level)) is not None:
        root = level

    overrides = dict(_LEVELS.overrides)
    raw_levels = block.get("logLevels")
    if raw_levels is None:
        overrides = {}
    elif isinstance(raw_levels, Mapping):
        overrides = {}
        for prefix, value in raw_levels.items():
            name = prefix.strip() if isinstance(prefix, str) else ""
            if not name:
                _warn_invalid("logLevels", prefix)
                continue
            if (level := _level_or_none(f"logLevels.{name}", value)) is not None:
                overrides[name] = level
    else:
        _warn_invalid("logLevels", raw_levels)

    if root == _LEVELS.root and overrides == _LEVELS.overrides:
        return
    _LEVELS.root = root
    _LEVELS.overrides = overrides
    _apply_levels()
    # Operator question: "did my level change reach this pod, and when?"
    get_logger("hope_obs.log_config").info(
        "hope_obs.log_config.applied",
        logLevel=contract_level_name(root),
        logLevels={name: contract_level_name(level) for name, level in overrides.items()},
    )


# --------------------------------------------------------------------------- setup


def configure_logging(config: ObservabilityConfig) -> None:
    """Install the contract logging chain on the root logger. Idempotent.

    Call it once at startup, before any logger is used.
    ``configure_observability`` and ``configure_worker_observability`` both call
    it, so a service that already called it directly pays nothing — except that
    the uvicorn bridge and the third-party caps are re-applied, because uvicorn
    may have installed its own config in between.
    """
    global _SETUP_DONE
    _bridge_uvicorn()
    if _SETUP_DONE:
        _apply_levels()
        return
    _SETUP_DONE = True

    shared = _shared_processors(config)
    stream = sys.stdout

    structlog.configure(
        processors=[
            # Drop a disabled line BEFORE redaction and rendering pay for it.
            structlog.stdlib.filter_by_level,
            *shared,
            structlog.stdlib.ProcessorFormatter.wrap_for_formatter,
        ],
        wrapper_class=structlog.stdlib.BoundLogger,
        context_class=dict,
        logger_factory=structlog.stdlib.LoggerFactory(),
        cache_logger_on_first_use=True,
    )

    renderer: Processor
    if _resolve_format(config, stream) == "pretty":
        renderer = structlog.dev.ConsoleRenderer(
            event_key="message",
            colors=stream.isatty(),
            exception_formatter=structlog.dev.plain_traceback,
        )
    else:
        renderer = _contract_json_renderer

    formatter = structlog.stdlib.ProcessorFormatter(
        processors=[structlog.stdlib.ProcessorFormatter.remove_processors_meta, renderer],
        # The stdlib entrance: third-party records run the same chain (F-05).
        foreign_pre_chain=shared,
    )

    root = logging.getLogger()
    for existing in root.handlers[:]:
        root.removeHandler(existing)

    handler = logging.StreamHandler(stream)
    handler.setFormatter(formatter)
    handler.addFilter(_ThirdPartyRecordFilter())
    handler.addFilter(_WarningOnceFilter())
    root.addHandler(handler)

    bootstrap = resolve_log_level(config.log_level)
    _LEVELS.bootstrap = bootstrap
    _LEVELS.root = bootstrap
    _LEVELS.overrides = {}
    _LEVELS.warned = set()
    _apply_levels()

    # `warnings.warn` → the `py.warnings` logger → this chain, not raw stderr.
    logging.captureWarnings(True)


def get_logger(name: str) -> structlog.stdlib.BoundLogger:
    """Return a bound logger. Safe at import time, before ``configure_logging``.

    structlog returns a lazy proxy that binds on first USE, so the usual
    module-level ``logger = get_logger(__name__)`` picks up the configuration
    installed later in ``main``.
    """
    return cast("structlog.stdlib.BoundLogger", structlog.get_logger(name))


def bind_request_context(**fields: str) -> None:
    """Bind fields onto every log line emitted in this context.

    Contextvars, so the binding follows the request through ``await`` points and
    does not leak to a concurrent one. ``RequestContextMiddleware`` binds
    ``requestId`` and ``tenantId`` (camelCase, like ``traceId``); the agent a
    request runs for is bound with ``bind_agent_slug`` and renders as
    ``agentSlug``. A handler may add its own fields, subject to the PHI rules — an
    identifier goes through ``redact_id`` first. Bind the contract's camelCase
    names; a snake_case ``request_id``/``tenant_id`` is folded into them.
    """
    structlog.contextvars.bind_contextvars(**fields)


def clear_request_context() -> None:
    """Drop everything ``bind_request_context`` bound in this context."""
    structlog.contextvars.clear_contextvars()


#: The log field naming the agent a request runs for (TASK-1179).
AGENT_SLUG_FIELD = "agentSlug"


def bind_agent_slug(value: object) -> str | None:
    """Bind the agent this request runs for onto its log lines; return it, or ``None``.

    Only a slug token is bound (`agent_slug_token`), so a malformed value can neither inject
    into a log line nor replace a slug already bound. A slug is a configuration identifier,
    not patient data. It is ATTRIBUTION ONLY: nothing may select a model, a config, a prompt
    or a permission from it. Between services it travels as an explicit ``agent_slug`` body
    field, never as a header (TASK-1179 OD-1). ``clear_request_context`` drops it.
    """
    from hope_obs.inference_attempt import agent_slug_token

    slug = agent_slug_token(value)
    if slug is not None:
        structlog.contextvars.bind_contextvars(**{AGENT_SLUG_FIELD: slug})
    return slug


def bound_agent_slug() -> str | None:
    """The agent bound by ``bind_agent_slug`` in this context, or ``None``."""
    from hope_obs.inference_attempt import agent_slug_token

    return agent_slug_token(structlog.contextvars.get_contextvars().get(AGENT_SLUG_FIELD))
