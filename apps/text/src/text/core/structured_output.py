"""What a ``json_schema`` request means on a vendor's constrained output (TASK-1156, TASK-1158,
TASK-1159).

Two adapters use this: ``output_config.format`` on the direct API, and ``outputConfig.textFormat`` on
Bedrock Converse, whose schema rules and limits AWS states for every family. Within a route the
SCHEMA decides, never the model, so no list of models exists here: what the constraint refuses is a
schema shape.

Two facts shape this module. ``anthropic.transform_schema`` closes objects and moves unsupported
keywords into the description, but it raises on the ``type: [X, "null"]`` every note template uses,
so type arrays become ``anyOf`` first. And a request may hold at most 16 union parameters, plus 24
optional ones on the direct API and 12 on Bedrock: the seeded live-turn schema has 44 unions, so it
can never use this route.
"""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import structlog
from anthropic import transform_schema

from text.models.requests import ResponseFormat

logger = structlog.get_logger(__name__)

#: Vendor wire limits on one request, not tuning values. Over either one the API answers 400.
MAX_UNION_PARAMETERS = 16
MAX_OPTIONAL_PARAMETERS = 24
#: Bedrock counts optional properties across the whole schema, and answers only after compiling it.
BEDROCK_MAX_OPTIONAL_PARAMETERS = 12

#: The fallback tool for a schema the constraint cannot take. The name is fixed because a template
#: title is not a legal tool name. `auto` is the only choice that works on every model, and it does
#: not promise a call, so the system prompt asks for one.
STRUCTURED_TOOL_NAME = "structured_output"
STRUCTURED_TOOL_INSTRUCTION = (
    f"Give your whole answer by calling the {STRUCTURED_TOOL_NAME} tool exactly once."
)

#: structlog event name for a schema a request named and the engine will not be held to.
UNCONSTRAINED_EVENT = "text.structured_output.unconstrained"

_ENVELOPE_KEYS = frozenset({"name", "schema", "strict", "description"})

#: Stay on the union node. Every other keyword describes one branch of it.
_UNION_LEVEL_KEYS = frozenset({"title", "description", "enum"})


def bare_schema(response_format: ResponseFormat | None) -> dict[str, Any] | None:
    """The JSON schema a request carries, without the OpenAI ``{name, schema, strict}`` envelope.

    A bare schema never qualifies as an envelope: ``schema`` is not a schema keyword, so a root made
    only of envelope keys with an object ``schema`` is unambiguous.
    """
    if (
        response_format is None
        or response_format.type != "json_schema"
        or not response_format.json_schema
    ):
        return None
    declared = response_format.json_schema
    inner = declared.get("schema")
    if isinstance(inner, dict) and set(declared) <= _ENVELOPE_KEYS:
        return inner
    return declared


def constrainable_schema(
    schema: dict[str, Any], *, max_optional: int = MAX_OPTIONAL_PARAMETERS
) -> dict[str, Any] | None:
    """``schema`` as the vendor's constraint accepts it, or ``None`` when it cannot be sent."""
    expanded = _without_type_arrays(schema)
    if any(_cannot_be_closed(node) for node in _nodes(expanded)):
        return None
    try:
        converted = transform_schema(expanded)
    except (AssertionError, AttributeError, TypeError, ValueError):
        return None
    nodes = list(_nodes(converted))
    unions = sum(1 for node in nodes if "anyOf" in node)
    optionals = sum(_optional_count(node) for node in nodes)
    if unions > MAX_UNION_PARAMETERS or optionals > max_optional:
        return None
    return converted


def record_unconstrained(*, provider: str, model: str | None) -> None:
    """Record a schema the engine will not be held to. NEVER raises: the call still runs."""
    logger.warning(UNCONSTRAINED_EVENT, provider=provider, model=model or "")


def _children(node: dict[str, Any]) -> Iterator[Any]:
    """The sub-schemas of one schema node. A property NAMED ``type`` is not the keyword."""
    for keyword in ("properties", "$defs"):
        group = node.get(keyword)
        if isinstance(group, dict):
            yield from group.values()
    for keyword in ("anyOf", "oneOf", "allOf"):
        group = node.get(keyword)
        if isinstance(group, list):
            yield from group
    if "items" in node:
        yield node["items"]


def _nodes(schema: Any) -> Iterator[dict[str, Any]]:
    if isinstance(schema, dict):
        yield schema
        for child in _children(schema):
            yield from _nodes(child)


def _without_type_arrays(node: Any) -> Any:
    """A copy with ``type: [X, "null"]`` spelled ``anyOf``. The input is never mutated."""
    if not isinstance(node, dict):
        return node
    out = dict(node)
    for keyword in ("properties", "$defs"):
        if isinstance(out.get(keyword), dict):
            out[keyword] = {k: _without_type_arrays(v) for k, v in out[keyword].items()}
    for keyword in ("anyOf", "oneOf", "allOf"):
        if isinstance(out.get(keyword), list):
            out[keyword] = [_without_type_arrays(item) for item in out[keyword]]
    if "items" in out:
        out["items"] = _without_type_arrays(out["items"])

    declared = out.get("type")
    if not isinstance(declared, list):
        return out
    if len(declared) == 1:
        out["type"] = declared[0]
        return out
    union = {key: out.pop(key) for key in _UNION_LEVEL_KEYS if key in out}
    del out["type"]
    union["anyOf"] = [
        {"type": "null"} if name == "null" else {**out, "type": name} for name in declared
    ]
    return union


def _cannot_be_closed(node: dict[str, Any]) -> bool:
    """Would closing this object delete what it allows? The API requires every object closed, so a
    free-form map would come back empty, which is worse than an unconstrained answer. A
    ``definitions`` block is left unconverted by the SDK, which would dangle its ``$ref``s.
    """
    if "definitions" in node:
        return True
    if node.get("type") != "object":
        return False
    return node.get("additionalProperties", False) is not False or not node.get("properties")


def _optional_count(node: dict[str, Any]) -> int:
    properties = node.get("properties")
    if not isinstance(properties, dict):
        return 0
    return len(set(properties) - set(node.get("required") or ()))
