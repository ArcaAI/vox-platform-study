"""Tenant-facing PHI redaction endpoint.

``POST /guardrail/redact`` surfaces the PII entity spans GLiNER already computes
for ``/guardrail/analyze`` — offsets + label + score — and were previously
discarded (see ``gliner.py::_sync_analyze``), then applies a masking function in
one of two modes:

* ``pseudonymize`` — clinical entities (medication/condition names, which GLiNER's
  ``PII_LABELS`` never includes) survive verbatim; identifiers are replaced with
  stable per-label placeholder tokens (``[PERSON_1]``, ``[EMAIL_1]``, ...) so
  co-reference within the text is preserved for a downstream NER call. Used before
  the finalized transcript reaches NLP.
* ``full`` — every flagged span becomes the generic marker ``[REDACTED]`` (no
  label leaks). Used for retained / derived / cross-patient artifacts (the DNA
  writing-style corpus, the gate-edit exemplar bank).

DECISION #12 (CONFIRMED) — the pseudonymization mechanism is stable
per-label, per-distinct-value token substitution, verified against `apps/nlp`'s
actual entity-linking (`ontology_linker.py` + `token_classifier.py`), not assumed:
`OntologyLinker.link()` is a stateless per-span dictionary lookup with no
coreference machinery, so it neither needs nor benefits from stable tokens — but
that is moot either way, because GLiNER's `PII_LABELS` never include a clinical
entity category, so medication/condition/symptom/lab/procedure spans are never
masked under EITHER mode; clinical-term preservation is a structural property of
the label taxonomy, not of the masking choice. The real reason to prefer distinct
per-entity tokens over a single collapsed `[REDACTED]` for `pseudonymize` is the
transformer NER model in `token_classifier.py` that re-tags the WHOLE
pseudonymized document: collapsing every identifier to one repeated literal
string is an unnatural, degenerate token pattern (rare in the model's training
distribution) that transformer attention can latch onto, whereas distinct tokens
(`[PERSON_1]`, `[PERSON_2]`, `[EMAIL_1]`, ...) preserve ordinary token diversity
and keep `NegExAssertionClassifier`'s pre-context trigger scan unaffected either
way (its lexicon never matches on names). `_apply_mask`'s pseudonymize branch
stays the single-function seam for a future mechanism change.

Sits behind the ``X-Service-Token`` middleware exactly like ``/guardrail/analyze``
and ``/guardrail/ground`` (nothing here is exempt).

Fail posture — FAIL-CLOSED, the deliberate inverse of the legacy fail-open
``/guardrail/analyze``: a missing DB model selection is HTTP 503; a runtime
extraction failure is a non-200 error. This endpoint NEVER answers 200 with
`sanitized_text` equal to (or derived from) unredacted input on an error path —
a caller that gets 200 back can trust `text` was actually run through PII
extraction. PHI hygiene: request/response text is never logged, only counts.
"""

from __future__ import annotations

import asyncio
import time
from datetime import UTC, datetime
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from guardrail.core.dependencies import (
    ModelUnavailableError,
    get_safety_analyzer,
    require_tenant_id,
    resolve_screen_policy,
)
from guardrail.core.logging import get_logger
from guardrail.services.pii_extraction import DocumentSpan, extract_spans, with_rule_spans
from guardrail.services.pii_structured import compile_rules

logger = get_logger(__name__)

router = APIRouter()

RedactMode = Literal["pseudonymize", "full"]

_GENERIC_MASK = "[REDACTED]"

#: Fallback character budget for ONE GLiNER extraction call, used when the
#: control plane has no opinion (fresh database, gateway unreachable). The
#: authoritative value is the `guardrail.redact.chunkChars` registry key a
#: platform admin manages; see `_resolve_chunk_chars`. Deliberately NOT an env
#: var — a chunk budget must be tunable without redeploying guardrail.
#:
#: 4,000 is the measured knee of the cost curve (100,000-char corpus, CPU-only):
#: 8,000 → 17.5s, 4,000 → 9.7s, 2,000 → 9.3s, 1,000 → 9.9s, with peak RSS flat at
#: ~2.7-2.9GB throughout (the floor is the model itself, not the chunk) and an
#: IDENTICAL entity count at every size. Smaller chunks are faster because the
#: per-call cost is super-linear; below ~2,000 the per-call overhead starts
#: winning it back, and shrinking further would only cost the model context.
_DEFAULT_CHUNK_CHARS = 4000

#: The split and the span type live in `services/pii_extraction.py`, shared with
#: the inbound screen (TASK-1035).
_Span = DocumentSpan


class RedactEntityModel(BaseModel):
    """One masked PII span; offsets index the SUBMITTED `text`."""

    label: str = Field(..., description="GLiNER PII label, e.g. person, date_of_birth, email")
    start: int = Field(..., description="Character offset start within `text`")
    end: int = Field(..., description="Character offset end within `text`")
    score: float = Field(..., description="Confidence score (0.0-1.0)")


class RedactRequest(BaseModel):
    """Request model for PHI redaction."""

    text: str = Field(..., description="Text to redact")
    mode: RedactMode = Field(
        ...,
        description=(
            "pseudonymize (preserve clinical terms; mask identifiers with stable "
            "per-label tokens) | full (blanket redaction of every flagged span)"
        ),
    )
    request_id: str | None = Field(None, description="Optional request ID for tracking")


class RedactResponse(BaseModel):
    """Response model for PHI redaction."""

    sanitized_text: str = Field(
        ..., description="`text` with every flagged PII span masked per `mode`"
    )
    entities: list[RedactEntityModel] = Field(
        ...,
        description="The PII spans that were masked — offsets index the ORIGINAL `text`",
    )
    mode: RedactMode
    processing_time_ms: float = Field(..., description="Processing time in milliseconds")
    request_id: str = Field(..., description="Request ID for tracking")
    timestamp: str = Field(..., description="Redaction timestamp")


async def _resolve_chunk_chars(app_state: Any) -> int:
    """Read the admin-managed chunk budget from the control plane.

    `global-kv` tier: the value lives in `GlobalSetting`
    (`guardrail.redact.chunkChars`) and arrives over the same
    `/internal/effective-config` pull the model-cache retention knobs use, so a
    platform admin can retune it without a redeploy. NEVER raises and never
    yields "unbounded": no client, a down gateway, or no opinion all fall back
    to `_DEFAULT_CHUNK_CHARS`.
    """
    client = getattr(app_state, "effective_config_client", None)
    if client is None:
        return _DEFAULT_CHUNK_CHARS

    try:
        snapshot = await client.get()
        return int(snapshot.redaction().get("chunk_chars", _DEFAULT_CHUNK_CHARS))
    except Exception as exc:  # noqa: BLE001 — a config read may never break redaction
        logger.warning(
            "guardrail.redact.chunk_config_error",
            error=str(exc),
            error_type=type(exc).__name__,
        )
        return _DEFAULT_CHUNK_CHARS


async def _extract_spans(
    analyzer: Any, text: str, chunk_chars: int, *, concurrency: int = 4
) -> list[_Span]:
    """Extract PII spans over bounded chunks, in document coordinates.

    The chunks run ``concurrency`` at a time (`services/pii_extraction.extract_spans`;
    TASK-1047 replaced the unbounded fan-out). Any chunk raising propagates — the
    endpoint's fail-closed posture is unchanged, and a partially-extracted document
    must never be answered with 200.
    """
    return await extract_spans(
        analyzer.extract_pii_entities, text, chunk_chars, concurrency=concurrency
    )


def _apply_mask(text: str, entities: list[_Span], mode: RedactMode) -> str:
    """Replace entity spans with a mask, right-to-left so earlier offsets stay valid."""
    if not entities:
        return text

    if mode == "full":
        result = text
        for e in sorted(entities, key=lambda e: e.start, reverse=True):
            result = result[: e.start] + _GENERIC_MASK + result[e.end :]
        return result

    # pseudonymize: stable per-label, per-distinct-value token. Assign tokens in
    # left-to-right (document) order so `_1` is always the first-occurring
    # distinct value of a label, then apply the substitution right-to-left.
    token_by_key: dict[tuple[str, str], str] = {}
    counter_by_label: dict[str, int] = {}
    for e in sorted(entities, key=lambda e: e.start):
        key = (e.label, text[e.start : e.end].strip().lower())
        if key not in token_by_key:
            counter_by_label[e.label] = counter_by_label.get(e.label, 0) + 1
            token_by_key[key] = f"[{e.label.upper()}_{counter_by_label[e.label]}]"

    result = text
    for e in sorted(entities, key=lambda e: e.start, reverse=True):
        key = (e.label, text[e.start : e.end].strip().lower())
        result = result[: e.start] + token_by_key[key] + result[e.end :]
    return result


@router.post("/guardrail/redact", response_model=RedactResponse)
async def redact_text(
    request: RedactRequest,
    http_request: Request,
    analyzer: Any = Depends(get_safety_analyzer),
) -> RedactResponse:
    """Redact PII from `text` per `mode`. Fail-closed: never 200 with unredacted text.

    the GLiNER model is DB-selected (``guardrail.safety`` — the SAME
    selection ``/guardrail/analyze`` uses) and loaded lazily on first use; a
    missing DB selection fails closed with 503 (raised by `get_gliner_model_id`).
    A runtime extraction error is mapped to 502 rather than degrading to an
    unredacted 200 — the opposite posture of `/guardrail/analyze`'s legacy
    fail-open error branch.
    """
    start_time = time.monotonic()
    app_state = http_request.app.state

    # `get_safety_analyzer` already raised 428 (no tenant) / 503 (no selection or
    # no taxonomy) before this body ran.
    chunk_chars = await _resolve_chunk_chars(app_state)
    # TASK-1047 C2: an admin-tuned chunk may never exceed the screen window, which
    # is itself bounded by apps/nlp's input ceiling (a larger chunk would be a 413),
    # and the chunks of one request share the screen's per-request concurrency.
    screen_policy = await resolve_screen_policy(app_state, require_tenant_id(http_request))
    window_chars, _overlap = screen_policy.screen_window_geometry
    chunk_chars = min(chunk_chars, window_chars) if chunk_chars > 0 else window_chars

    try:
        rules = compile_rules(
            getattr(getattr(analyzer, "policy", None), "pii_structured_rules", None)
        )
        entities = await _extract_spans(
            analyzer,
            request.text,
            chunk_chars,
            concurrency=screen_policy.screen_window_concurrency,
        )
        entities = await asyncio.to_thread(with_rule_spans, rules, request.text, entities)
    except ModelUnavailableError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except Exception as exc:
        # FAIL-CLOSED: never fall through to a 200 echoing `text` back. PHI-safe:
        # log the error type/count only, never the text.
        logger.error("guardrail.redact.extract_failed", error_type=type(exc).__name__)
        raise HTTPException(status_code=502, detail="PHI redaction failed") from exc

    sanitized_text = _apply_mask(request.text, entities, request.mode)
    processing_time = (time.monotonic() - start_time) * 1000

    return RedactResponse(
        sanitized_text=sanitized_text,
        entities=[
            RedactEntityModel(label=e.label, start=e.start, end=e.end, score=e.score)
            for e in entities
        ],
        mode=request.mode,
        processing_time_ms=processing_time,
        request_id=request.request_id or f"redact_{int(time.time() * 1000)}",
        timestamp=datetime.now(UTC).isoformat(),
    )
