"""Execute a NotePlan: its calls in parallel over ONE block prefix, merge, check, repair once.

The executor never picks a model and never composes inputs. apps/api composed the plan (blocks,
headings, calls, budget) and the CALLER supplies the system prompt, the rendered block prefix and
the text-call function — the ``harness-doc`` activity and the governed finalizer each use their
own existing Text call path. Everything here is Temporal-free; the activities record the steps.

Every call is ``prefix + "\\n\\n" + directive``: the prefix is byte-identical across calls so the
engine reuses its KV prefix, and the directive (which sections to write) is always last.

Trajectory seq offsets inside one activity's 16-wide seq base (pinned by the tests):

* ``0``      — the governed finalizer's NODE step;
* ``1..10``  — one LLM_CALL per plan call (``calls[i]`` at ``1 + i``);
* ``11``     — the repair LLM_CALL;
* ``12..15`` — a call or repair that FAILED (a call cut off by its output budget included).

An answer that stopped because it ran out of output tokens (``stop_reason == "length"``) is never
merged: a cut-off section is a wrong note. The call is retried ONCE with more room — twice its
cap, bounded by what the model's window leaves after the prompt and the plan's safety margin, and
by what the caller's remaining time budget can pay for at the pace the cut-off answer was written
(no retry at all when not even an equal-sized one would finish) — and a second cut-off fails the
call. A note in which no section was written at all is not a note
either: the executor raises instead of assembling one from the not-discussed marker.
"""

from __future__ import annotations

import asyncio
import hashlib
import re
import time
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime
from typing import Any, Literal

import structlog

from harness.services.note_plan.coverage import (
    _source_texts,
    check_coverage,
    cite_segment_labels_only,
    cited_labels,
    directive_leak_gap,
    expand_citation_ranges,
    gap_section_keys,
    mark_stripped_citations,
    redaction_placeholders,
    repair_directive,
    stored_source_labels,
    strip_repair_directives,
    strip_unknown_citations,
)
from harness.services.note_plan.critical_term_flags import with_laterality_flags
from harness.services.note_plan.denial_polarity import denied_findings_out
from harness.services.note_plan.indications import guard_indications
from harness.services.note_plan.key_changes import key_change_gaps
from harness.services.note_plan.ledger_first import apply_ledger_first
from harness.services.note_plan.merge import (
    NOT_DISCUSSED_MARKER,
    merge_sections,
    merge_sources,
    parse_answer,
)
from harness.services.note_plan.models import (
    MAX_NOTE_PLAN_CALLS,
    CoverageEncounterSource,
    CoverageGap,
    CoveragePromptSources,
    CoverageResultV1,
    NotePlanHeading,
    NotePlanV1,
)
from harness.services.note_plan.postpass import (
    postprocess_note,
    restore_missing_facts,
    settle_coverage,
    stopped_drugs_out,
)
from harness.services.note_plan.regen_guard import (
    is_regression_gap,
    regression_gaps,
    regression_guard_enabled,
    restore_lost_statements,
    settle_regressions,
    without_fact_ids,
)
from harness.services.note_plan.section_form import FORM_BULLETS, format_bullet_sections
from harness.services.note_plan.stale_doses import (
    drop_closed_gaps,
    mark_stale_doses,
    settle_unchecked_stale_doses,
)
from harness.services.note_plan.template_rules import (
    enforce_template_rules,
    record_left_in_today_only_gaps,
)
from harness.services.note_plan.third_party import third_party_out
from harness.services.note_plan.vital_limits import vital_limit_gaps
from harness.services.text_client import TextGuardrailBlocked, TextServiceError
from harness.temporal.interpreter.compose_messages import EMPTY_SECTION_MARKER, compose_messages

logger = structlog.get_logger(__name__)

#: At most this many calls in flight at once — the plan's own cap.
MAX_PARALLEL_CALLS = MAX_NOTE_PLAN_CALLS

#: The seq stride both workflows allocate per activity.
SEQ_STRIDE = 16
NODE_STEP_OFFSET = 0
CALL_STEP_OFFSET_BASE = 1
REPAIR_STEP_OFFSET = CALL_STEP_OFFSET_BASE + MAX_NOTE_PLAN_CALLS
FAILED_STEP_OFFSET_BASE = REPAIR_STEP_OFFSET + 1
MAX_FAILED_STEPS = SEQ_STRIDE - FAILED_STEP_OFFSET_BASE

#: `AiActivityKind` members the run-record mapper reads off `stats.activity_kind`.
ACTIVITY_NOTE_GENERATE = "NOTE_GENERATE"
ACTIVITY_NOTE_SECTION_REGEN = "NOTE_SECTION_REGEN"
ACTIVITY_NOTE_SECTION_GROUP = "NOTE_SECTION_GROUP"
ACTIVITY_NOTE_REPAIR = "NOTE_REPAIR"

#: TASK-1069 P-5 — the stored text of a section whose group failed (after its retry and the repair).
#: Deterministic, bracket-free (a ``[...]`` would read as a redaction placeholder), and paired with
#: an ``ungrounded`` coverage gap per section so review shows it and offers the section regenerate.
SECTION_NOT_GENERATED_MARKER = (
    "Not generated — this section could not be written automatically. "
    "Regenerate this section before signing."
)

#: The normalised stop reason of an answer the output budget cut off (``apps/text`` stats).
STOP_LENGTH = "length"
#: A cut-off call is retried once with this many times its cap (bounded by the window).
TRUNCATION_RETRY_GROWTH = 2


#: TASK-1079 P1 — what each section property of a plan call's schema says it holds.
_SECTION_DESCRIPTION = (
    "This section's note text, or exactly "
    f"{EMPTY_SECTION_MARKER} when no source states a fact for this heading."
)


#: TASK-1107 F2 — the most of a heading's template instruction one schema property carries. The
#: schema travels on EVERY call (strict decoding compiles it, and engines that render it into the
#: prompt repeat each description), so a 5 000-char authored instruction must not ride twelve
#: times. 1 200 keeps every seeded ArcaAI instruction but the two longest whole (p99 is 1 062 of
#: 240), and bounds a twelve-section single-pass schema at ~15 k characters.
MAX_SECTION_INSTRUCTION_CHARS = 1200

#: TASK-1107 F2 — the marker sentence that follows a heading's own instruction. It overrides any
#: "omit the heading" / "leave it null" the instruction says: this schema requires every key, as a
#: string, so the marker is the only empty answer it can hold (OD-1).
_SECTION_MARKER_SENTENCE = (
    f"If no source states a fact for this heading, write exactly {EMPTY_SECTION_MARKER}"
    " — never null, and never leave the heading out."
)

#: TASK-1107 OD-2 — a plan heading whose instruction names its groups keeps them in its ONE field.
_GROUPED_PLAN_SENTENCE = (
    "Write each group that has content as its own labelled line group; "
    "a prescription made today belongs here."
)

#: BUG-098 — what a BULLETS section's property adds; ``section_form`` guarantees the shape.
_BULLET_SENTENCE = 'Write each item on its own line starting with "- ".'

#: A group header line in a template instruction: ``* Treatment Orders*`` / ``**Follow-up**``.
_GROUP_HEADER = re.compile(r"^\*{1,2}[^*\n]{2,80}\*{1,2}$")
_PLAN_HEADING = re.compile(r"\bplan\b", re.IGNORECASE)


def _capped_instruction(instruction: str) -> str:
    """``instruction`` within :data:`MAX_SECTION_INSTRUCTION_CHARS`, cut at the last whole line
    (else the last sentence, else the cap) and marked ``…`` when cut."""
    if len(instruction) <= MAX_SECTION_INSTRUCTION_CHARS:
        return instruction
    room = MAX_SECTION_INSTRUCTION_CHARS - 2  # "\n…" / " …"
    head = instruction[:room]
    cut = head.rfind("\n")
    if cut > 0:
        return f"{head[:cut].rstrip()}\n…"
    cut = head.rfind(". ")
    return f"{head[: cut + 1] if cut > 0 else head.rstrip()} …"


def _section_description(heading: NotePlanHeading | None) -> str:
    """What one section property says it holds: the heading's template instruction followed by the
    marker sentence, or the generic description when the heading carries no instruction."""
    if heading is None:
        return _SECTION_DESCRIPTION
    instruction = (heading.instruction or "").strip()
    bullets = heading.form == FORM_BULLETS
    if not instruction:
        return f"{_BULLET_SENTENCE}\n{_SECTION_DESCRIPTION}" if bullets else _SECTION_DESCRIPTION
    parts = [_capped_instruction(instruction)]
    if bullets:
        parts.append(_BULLET_SENTENCE)
    groups = sum(1 for line in instruction.splitlines() if _GROUP_HEADER.match(line.strip()))
    plan_like = _PLAN_HEADING.search(f"{heading.key.replace('_', ' ')} {heading.title}")
    if groups >= 2 and plan_like:
        parts.append(_GROUPED_PLAN_SENTENCE)
    parts.append(_SECTION_MARKER_SENTENCE)
    return "\n".join(parts)


def section_response_format(
    section_keys: Sequence[str], headings: Sequence[NotePlanHeading] = ()
) -> dict[str, Any]:
    """The answer shape ONE call is asked for: one string per section it was given, keyed by
    section key, and nothing else.

    Constraining each call to its own keys is what keeps a model from inventing its own layout
    (a title-keyed object, a list per section) that the merge would otherwise have to guess at.

    TASK-1069 S1 — the call no longer writes the finalizer's ``sources`` / ``redactions``: they were
    59 % of a finalize answer's output tokens, and the reasoning-off leak appeared only on calls
    shaped with them. Code derives both from the stored note (:func:`execute_plan`).

    TASK-1079 P1 — every key stays REQUIRED, and each property says what a section with nothing
    recorded holds: exactly :data:`EMPTY_SECTION_MARKER`, the marker platform rule 4 and the
    finalizer prompt name too.

    TASK-1107 F2 — given the plan's ``headings``, each property's description is that section's
    template instruction followed by the marker sentence (:func:`_section_description`); a heading
    with no instruction, or no headings at all, keeps the generic description.
    """
    keys = list(dict.fromkeys(section_keys))
    by_key = {heading.key: heading for heading in headings}
    return {
        "type": "json_schema",
        "json_schema": {
            "name": "note_plan_sections_output",
            "strict": True,
            "schema": {
                "type": "object",
                "additionalProperties": False,
                "required": keys,
                "properties": {
                    key: {"type": "string", "description": _section_description(by_key.get(key))}
                    for key in keys
                },
            },
        },
    }


def call_step_offset(index: int) -> int:
    """The seq offset of ``calls[index]`` (0-based)."""
    if not 0 <= index < MAX_NOTE_PLAN_CALLS:
        raise ValueError(f"note plan call index {index} is outside the plan cap")
    return CALL_STEP_OFFSET_BASE + index


def failed_step_offset(index: int) -> int | None:
    """The seq offset of the ``index``-th FAILED call, or ``None`` past the stride (dropped)."""
    return FAILED_STEP_OFFSET_BASE + index if 0 <= index < MAX_FAILED_STEPS else None


@dataclass(frozen=True)
class NoteCallRequest:
    call_id: str
    #: 1-based position in the plan's calls; ``None`` for the repair.
    call_index: int | None
    section_keys: tuple[str, ...]
    system: str | None
    user: str
    max_tokens: int
    kind: Literal["call", "repair"] = "call"
    #: The structured-output constraint this call is sent with (:func:`section_response_format`).
    response_format: dict[str, Any] | None = None
    #: ``1`` on the one retry of a call its output budget cut off (callers key idempotency on it).
    retry: int = 0
    #: TASK-1047 FC-4 — the plan call's gateway-verified ``systemGovernance``, forwarded verbatim.
    system_governance: dict[str, Any] | None = None


@dataclass(frozen=True)
class NoteCallResult:
    content: str
    stats: dict[str, Any] = field(default_factory=dict)
    provider: str = ""
    model: str = ""
    usage: dict[str, Any] = field(default_factory=dict)
    #: The caller's own result object, carried for the caller (never inspected here).
    raw: Any = None
    #: The candidate that served, when the call walked a fallback chain (``fallback.py``).
    attempt: Any = None
    #: The candidates tried and lost before the one that served (``fallback.FailedLeg``).
    failed_legs: tuple[Any, ...] = ()
    #: The normalised stop reason (``"length"`` = the output budget ran out).
    stop_reason: str = ""


def stop_reason_of(result: Any) -> str:
    """The normalised stop reason of a Text result: ``stats.stop_reason``, else ``finish_reason``."""
    stats = getattr(result, "stats", None)
    stop = stats.get("stop_reason") if isinstance(stats, dict) else None
    if isinstance(stop, str):
        return stop
    finish = getattr(result, "finish_reason", "")
    return finish if isinstance(finish, str) else ""


class NoteOutputTruncated(RuntimeError):
    """The call's answer was cut off by its output budget (after the one retry, when allowed)."""


@dataclass(frozen=True)
class TruncatedAttempt:
    """One answer the output budget cut off: recorded on the run record, never merged."""

    request: NoteCallRequest
    started_at: datetime
    ended_at: datetime
    result: NoteCallResult


class NoteCallAttemptsLost(Exception):  # noqa: N818 — a carrier, raised for the executor
    """Every candidate a call was allowed to try lost. Carries the LAST error (what the activity
    judges retry-safety on), the candidate that raised it, and the legs lost before it."""

    def __init__(self, error: BaseException, attempt: Any, failed_legs: tuple[Any, ...]) -> None:
        super().__init__(str(error))
        self.error = error
        self.attempt = attempt
        self.failed_legs = failed_legs


@dataclass
class NoteCallRecord:
    request: NoteCallRequest
    started_at: datetime
    ended_at: datetime | None = None
    result: NoteCallResult | None = None
    error: BaseException | None = None
    #: The candidate that served (or lost last); ``None`` without a fallback walk.
    attempt: Any = None
    #: Candidates tried and lost before ``attempt`` (``fallback.FailedLeg``).
    failed_legs: tuple[Any, ...] = ()
    #: Answers cut off by the output budget (the first try, and the retry when it was cut too).
    truncated: tuple[TruncatedAttempt, ...] = ()

    @property
    def call_id(self) -> str:
        return self.request.call_id


@dataclass
class NotePlanExecution:
    #: ``{case_note, redactions, sources: [{sectionKey, refs}]}`` — the finalizer output shape.
    document: dict[str, Any]
    coverage: CoverageResultV1
    #: Every call made, in plan order, then the repair when one ran.
    records: list[NoteCallRecord]
    #: The sections this run wrote (``section_regen``: only the regenerated ones).
    regenerated_keys: tuple[str, ...]
    #: Why gaps went unrepaired: ``"budget"`` (no room left in the activity for the call) or
    #: ``"disabled"`` (the plan allows no repair). ``None`` when no repair was needed or it ran.
    #: The coverage stays ``gaps`` either way, so the note goes to review.
    repair_skipped: Literal["budget", "disabled"] | None = None
    #: TASK-1069 P-5 — sections whose group failed and that the repair did not write either: each
    #: is stored as :data:`SECTION_NOT_GENERATED_MARKER` with a coverage gap. Empty on a whole note.
    failed_section_keys: tuple[str, ...] = ()
    #: TASK-1095 Exp B — what the experiment-only ledger-first pass did; ``None`` when it was off.
    ledger_first: dict[str, Any] | None = None


class NotePlanCallFailed(RuntimeError):
    """A plan call raised and no note was assembled: the only call of a single-pass plan, every
    group of a multi-group plan, any call of a ``section_regen``, or a guardrail refusal (the
    node holds). TASK-1069 P-5: one failed group of a final note no longer raises this."""

    def __init__(self, records: list[NoteCallRecord]) -> None:
        failed = [r.call_id for r in records if r.error is not None]
        super().__init__(f"note plan call(s) failed: {failed}")
        self.records = records

    @property
    def truncated_only(self) -> bool:
        """Every failed call was cut off by its output budget (no other cause)."""
        errors = [r.error for r in self.records if r.error is not None]
        return bool(errors) and all(isinstance(e, NoteOutputTruncated) for e in errors)


class NotePlanEmptyNote(NotePlanCallFailed):
    """Every call answered, but no section of the note was written: there is no note to store."""

    def __init__(self, records: list[NoteCallRecord]) -> None:
        RuntimeError.__init__(self, "the note plan wrote no section")
        self.records = records


#: Errors whose message this package wrote (PHI-free by construction) and may therefore be
#: logged verbatim. Any other exception is logged by TYPE only: its text is not ours to vouch for.
_OWN_MESSAGE_ERRORS: tuple[type[BaseException], ...] = (TextServiceError, NoteOutputTruncated)
_LOGGED_ERROR_MAX_CHARS = 300


def failed_call_log_fields(records: Sequence[NoteCallRecord]) -> list[dict[str, Any]]:
    """One structured-log field set per FAILED call — the cause a degraded note is logged with.

    TASK-1068 — a ``note_plan_call_failed`` used to leave no log line at all: the cause lived
    only on the in-memory record. ``after_send`` is the line's key fact: True means the prompt
    reached Text and the response was lost (a read timeout, or the per-call governor timeout),
    which is exactly the case nothing re-issues.
    """
    described: list[dict[str, Any]] = []
    for record in records:
        error = record.error
        if error is None:
            continue
        fields: dict[str, Any] = {
            "call_id": record.call_id,
            "call_kind": record.request.kind,
            "error_type": type(error).__name__,
            "after_send": bool(getattr(error, "after_send", False)),
            "max_tokens": record.request.max_tokens,
            "lost_legs": len(record.failed_legs),
            "truncated_answers": len(record.truncated),
        }
        if isinstance(error, _OWN_MESSAGE_ERRORS):
            fields["error"] = str(error)[:_LOGGED_ERROR_MAX_CHARS]
        provider = getattr(record.attempt, "provider", None)
        model = getattr(record.attempt, "model", None)
        if provider:
            fields["provider"] = provider
        if model:
            fields["model"] = model
        if record.ended_at is not None:
            elapsed = record.ended_at - record.started_at
            fields["duration_ms"] = int(elapsed.total_seconds() * 1000)
        described.append(fields)
    return described


GenerateFn = Callable[[NoteCallRequest], Awaitable[NoteCallResult]]


def note_plan_call_key(plan_id: str, request: NoteCallRequest, fallback_index: int = 0) -> str:
    """TASK-1069 S4 — the governed finalizer's Idempotency-Key for one plan call.

    ``note-plan:{plan_id}:{call_id}[:retry:N][:fallback:i]`` — a plan id is unique per composition,
    so the key is stable across a retry of the activity (a re-run is answered from Text's cache) and
    distinct per call. A cut-off call's retry (more room) and a fallback candidate are different
    generations and take their own suffix, or Text's cache would answer them with the first one.
    """
    key = f"note-plan:{plan_id}:{request.call_id}"
    if request.retry:
        key += f":retry:{request.retry}"
    if fallback_index:
        key += f":fallback:{fallback_index}"
    return key


def render_user_prefix(plan: NotePlanV1) -> str:
    """The plan's blocks, in plan order, wrapped as external data — the shared call prefix."""
    return compose_messages(
        platform_rules="",
        resolved_prompt=None,
        scope={},
        data_blocks=[
            {"key": block.key, "label": block.label, "content": block.content}
            for block in plan.blocks
        ],
    ).user


def _now() -> datetime:
    return datetime.now(UTC)


def _monotonic() -> float:
    return time.monotonic()


def _affordable_retry_cap(
    cap: int, cut_tokens: int, cut_seconds: float, remaining_seconds: float | None
) -> int | None:
    """The retry cap the remaining time budget can pay for, or ``None`` when no retry can finish.

    A retry regenerates the whole answer, so it is costed at the pace the cut-off answer was
    written (``cut_seconds`` for ``cut_tokens``). A retry that is not larger than the answer
    that was cut off would only be cut off again, so it is not worth starting.
    """
    if remaining_seconds is None or cut_seconds <= 0:
        return cap
    affordable = int(cut_tokens * max(0.0, remaining_seconds) / cut_seconds)
    bounded = min(cap, affordable)
    return bounded if bounded > cut_tokens else None


async def _run(
    generate: GenerateFn,
    request: NoteCallRequest,
    gate: asyncio.Semaphore,
    *,
    retry_max_tokens: int | None = None,
    allow_retry: Callable[[], bool] = lambda: True,
    remaining_seconds: Callable[[], float | None] | None = None,
) -> NoteCallRecord:
    async with gate:
        record = NoteCallRecord(request=request, started_at=_now())
        truncated: list[TruncatedAttempt] = []
        current = request
        try:
            while True:
                started = _now()
                began = _monotonic()
                result = await generate(current)
                if result.stop_reason != STOP_LENGTH:
                    record.result = result
                    break
                truncated.append(TruncatedAttempt(current, started, _now(), result))
                retry_cap = retry_max_tokens
                if retry_cap is not None and remaining_seconds is not None:
                    retry_cap = _affordable_retry_cap(
                        retry_cap, current.max_tokens, _monotonic() - began, remaining_seconds()
                    )
                if current.retry or retry_cap is None or not allow_retry():
                    record.error = NoteOutputTruncated(
                        f"note plan call {request.call_id} was cut off by its output budget "
                        f"({current.max_tokens} tokens)"
                    )
                    break
                current = replace(current, max_tokens=retry_cap, retry=1)
            record.request = current
            if record.result is not None:
                record.attempt = record.result.attempt
                record.failed_legs = record.result.failed_legs
        except NoteCallAttemptsLost as lost:
            record.error = lost.error
            record.attempt = lost.attempt
            record.failed_legs = lost.failed_legs
        except Exception as exc:  # noqa: BLE001 — recorded, then raised as NotePlanCallFailed
            record.error = exc
        record.truncated = tuple(truncated)
        record.ended_at = _now()
        return record


def _retry_max_tokens(plan: NotePlanV1, call: Any) -> int | None:
    """The cap of a cut-off call's one retry, or ``None`` when the window leaves no more room."""
    room = plan.budget.context_window - call.prompt_tokens - plan.budget.safety_tokens
    cap = min(call.max_tokens * TRUNCATION_RETRY_GROWTH, room)
    return cap if cap > call.max_tokens else None


def _written(body: str | None) -> bool:
    text = (body or "").strip()
    return bool(text) and text != NOT_DISCUSSED_MARKER


def _user(prefix: str, directive: str) -> str:
    return f"{prefix}\n\n{directive}" if prefix else directive


#: A ledger fact id ("E2-F68").
_LEDGER_ID = re.compile(r"(?<![\w-])E\d+-F\d+(?![\w-])")
#: One citation with the spaces before it — one nested citation inside it (a ledger line quoted as
#: the citation), or left unclosed at the end of its line, included.
_DRAFT_CITATION = re.compile(r"[ \t]*\[(?:[^\[\]\n]|\[[^\[\]\n]*\])*(?:\]|(?=\n|$))", re.MULTILINE)


def _repair_draft(plan: NotePlanV1, text: str) -> str:
    """TASK-1079 r17 (F2) — the draft the ONE repair edits: the section's first-pass text
    (TASK-1045) with its ledger ids out. A citation carrying a fact id is written as it would be
    stored — a fact id that resolves cites its transcript label, one that resolves to nothing is
    gone — and a ledger row prefix copied into the prose ("E1-F24 plan: ") is gone. e2e r16: the
    repair is told to keep every sentence of its draft, so a ledger id left in it was echoed into
    the note. Every other citation is handed back as the model wrote it, an invented segment label
    included: the repair review names it (TASK-1066)."""

    def _citation(match: re.Match[str]) -> str:
        written = match.group(0)
        if not _LEDGER_ID.search(written):
            return written
        cited = written.lstrip(" \t")
        stored = cite_segment_labels_only(plan, strip_unknown_citations(plan, cited)[0])
        return f"{written[: len(written) - len(cited)]}{stored}" if stored else ""

    return without_fact_ids(_DRAFT_CITATION.sub(_citation, text))


def _repair_view(coverage: CoverageResultV1) -> CoverageResultV1:
    """TASK-1079 r17 (F2) — the coverage the repair review is built from: without an
    unresolved-citation gap that quotes a ledger fact id ("Citation E2-F68 … does not resolve"),
    which would hand the id back for nothing — :func:`_repair_draft` no longer carries it. Since
    D7 (owner decision 2026-10-21) the coverage reports no such gap; this keeps the repair's
    guarantee its own. An invented segment label's gap is kept: the repair is asked to fix it."""
    gaps = [
        gap
        for gap in coverage.gaps
        if not (gap.kind == "unresolved_citation" and _LEDGER_ID.search(gap.detail))
    ]
    return (
        coverage if len(gaps) == len(coverage.gaps) else coverage.model_copy(update={"gaps": gaps})
    )


def _call_governance(call: Any) -> dict[str, Any] | None:
    """TASK-1078 — a governed plan call's ``systemGovernance`` plus ``directive_digest``, the
    sha256 of its stripped directive: apps/text skips screening that per-call directive (the
    "Write all sections: …" user stretch) only when the digest matches it. ``None`` stays ``None``.
    """
    if not call.system_governance:
        return None
    digest = hashlib.sha256(call.directive.strip().encode()).hexdigest()
    return {**call.system_governance, "directive_digest": digest}


def with_directive_digest(
    governance: Mapping[str, Any] | None, plan: NotePlanV1, request: NoteCallRequest
) -> dict[str, Any] | None:
    """TASK-1078 — ``governance`` plus the ``directive_digest`` of the plan call ``request`` sends,
    for a sender whose governance is not the plan call's own (the governed ``core.agent``
    finalizer sends the agent's, TASK-1047 V7). A repair (no plan directive) and ``None`` are
    returned as they are."""
    if not governance:
        return None if governance is None else dict(governance)
    call = next((c for c in plan.calls if c.call_id == request.call_id), None)
    if request.kind != "call" or call is None:
        return dict(governance)
    digest = hashlib.sha256(call.directive.strip().encode()).hexdigest()
    return {**governance, "directive_digest": digest}


def _plan_governance(plan: NotePlanV1, section_keys: Sequence[str]) -> dict[str, Any] | None:
    """The ``systemGovernance`` the repair call sends: a plan call's own claim (every plan call
    sends the one system prompt), preferring a call that wrote one of the repaired sections.
    ``None`` when no plan call carried one — then apps/text screens the system itself, as before."""
    keys = set(section_keys)
    governed = [call for call in plan.calls if call.system_governance]
    for call in governed:
        if keys & set(call.section_keys):
            return dict(call.system_governance or {})
    return dict(governed[0].system_governance or {}) if governed else None


async def execute_plan(
    plan: NotePlanV1,
    *,
    system: str | None,
    user_prefix: str,
    generate: GenerateFn,
    preserved_sections: Mapping[str, str] | None = None,
    max_parallel: int = MAX_PARALLEL_CALLS,
    allow_repair: Callable[[], bool] = lambda: True,
    prime_shared_prefix: bool = False,
    remaining_seconds: Callable[[], float | None] | None = None,
    previous_sections: Mapping[str, str] | None = None,
    ledger_first: bool = False,
) -> NotePlanExecution:
    """Run ``plan.calls`` (bounded parallel), merge, check coverage, repair the gaps ONCE.

    Raises :class:`NotePlanCallFailed` when any call raised (the note is never assembled from
    a subset), and ``ValueError`` before any call when a ``section_regen`` plan's preserved
    sections were not supplied.

    TASK-1049 F9 / TASK-1050 — ``prime_shared_prefix`` runs the FIRST call alone and fans the rest
    out after it. Every call is the same byte-identical block prefix plus its own directive, and
    apps/text screens the prefix's data windows on each call; fanned out together, all N calls
    screen the same windows IN FLIGHT and none can reuse another's verdict, so the guardrail judge
    (the platform's bottleneck, TASK-1049 §12) does N times the work. Primed, the lead call fills
    guardrail's window cache and the rest hit it. A lead call guardrail REFUSED is not fanned out
    at all: the others carry the same data and would be refused the same way.

    ``remaining_seconds`` — the caller's remaining time budget (``ActivityBudget``), when it has
    one: a cut-off call's retry grows only as far as that budget pays for (see the module doc).

    ``previous_sections`` — TASK-1079 N2-C, a SUPERSEDING run only: the previous version's section
    text. A section this run wrote that lost grounded content the previous version stated is a
    regression gap (``regen_guard.py``): the one repair is asked to restore it, and what it still
    leaves out stays a gap on the stored note. ``None`` (a first run) changes nothing. The platform
    kill switch ``notePlan.regenerate.regressionGuard`` (default ON) turns the comparison off.

    ``ledger_first`` — TASK-1095 Exp B, EXPERIMENT ONLY (default ``False``; no production caller
    sets it): the current encounter's medications, denials and allergies are written from the fact
    ledger (``ledger_first.py``) on the note as stored, before its coverage is settled.
    """
    preserved = dict(preserved_sections or {})
    previous = dict(previous_sections or {})
    if previous and not await regression_guard_enabled():
        previous = {}
    # TASK-1092 w6a — the Document template's content rules, read from the template text the note
    # is written with (``template_rules``). What a rule takes out of the previous version (an
    # earlier encounter's block in a today-only section) is no regression to restore.
    template = system or plan.system
    if previous:
        previous = enforce_template_rules(plan, previous, list(previous), template, dates=False)
    if plan.preserve is not None:
        missing = sorted(set(plan.preserve.section_keys) - set(preserved))
        if missing:
            raise ValueError(f"preserved section text missing for: {missing}")

    # TASK-1069 S4 — a LATENCY plan was split to cut wall time: its groups run at the plan's own
    # parallelism and are never primed (P-7: L0 measured that a prime warms exactly one slot, and
    # running it alone first adds its whole latency to the note's).
    if plan.budget.parallel is not None:
        prime_shared_prefix = False
        max_parallel = min(max_parallel, plan.budget.parallel.max_parallel)
    gate = asyncio.Semaphore(max(1, min(max_parallel, MAX_PARALLEL_CALLS)))
    requests = [
        NoteCallRequest(
            call_id=call.call_id,
            call_index=index + 1,
            section_keys=tuple(call.section_keys),
            system=system,
            user=_user(user_prefix, call.directive),
            max_tokens=call.max_tokens,
            response_format=section_response_format(call.section_keys, plan.headings),
            system_governance=_call_governance(call),
        )
        for index, call in enumerate(plan.calls)
    ]

    def _start(index: int) -> Awaitable[NoteCallRecord]:
        return _run(
            generate,
            requests[index],
            gate,
            retry_max_tokens=_retry_max_tokens(plan, plan.calls[index]),
            allow_retry=allow_repair,
            remaining_seconds=remaining_seconds,
        )

    records: list[NoteCallRecord] = []
    pending = list(range(len(requests)))
    if prime_shared_prefix and len(requests) > 1:
        lead = await _start(0)
        records.append(lead)
        pending = pending[1:]
        if isinstance(lead.error, TextGuardrailBlocked):
            raise NotePlanCallFailed(records)
    records.extend(await asyncio.gather(*(_start(index) for index in pending)))
    failed_records = [record for record in records if record.error is not None]
    if failed_records:
        # TASK-1069 P-5 — a final note with several groups is assembled from the groups that
        # answered; only a note with nothing to assemble, a regenerate (the stored note is kept)
        # or a guardrail refusal (the node holds) fails the plan.
        partial_ok = plan.mode == "final" and len(records) > 1
        refused = any(isinstance(r.error, TextGuardrailBlocked) for r in failed_records)
        if not partial_ok or refused or len(failed_records) == len(records):
            raise NotePlanCallFailed(records)
    failed_keys = tuple(key for record in failed_records for key in record.request.section_keys)

    # TASK-1069 S1 — only the sections are read off an answer. A model that still lists its own
    # `sources` / `redactions` is not failed, and is not believed either: both are derived from the
    # text below, so they always agree with the note and never carry the identifier redacted.
    generated: dict[str, str] = {}
    for record in records:
        if record.error is not None:
            continue
        assert record.result is not None  # noqa: S101 — every errorless record has a result
        answer = parse_answer(record.result.content, plan, record.request.section_keys)
        # TASK-1092 w5a N-R19-6 — "[S71-S73 E2]" cites each line of the range.
        generated.update(
            {key: expand_citation_ranges(plan, text) for key, text in answer.sections.items()}
        )

    regenerated = tuple(key for call in plan.calls for key in call.section_keys)

    def _check(repair_passes: int) -> CoverageResultV1:
        whole = {**preserved, **generated}
        # Each section's sources are the citations its own text writes.
        sources = {key: cited_labels(generated[key]) for key in regenerated if key in generated}
        result = check_coverage(
            plan, whole, sources, repair_passes=repair_passes, checked_keys=regenerated
        )
        # TASK-1069 P-5 — a failed group's sections are gaps (the one repair call may still write
        # them); only the ones nothing wrote stay gaps.
        unwritten = [key for key in failed_keys if not _written(generated.get(key))]
        if unwritten:
            result = result.model_copy(
                update={
                    "status": "gaps",
                    "gaps": [
                        *result.gaps,
                        *(section_not_generated_gap(plan, k) for k in unwritten),
                    ],
                }
            )
        # TASK-1079 N2-C — a regenerate that lost what the previous version stated, read on the
        # note as it will be stored: the previous version is a stored note (review M2).
        return settle_regressions(result, _regressions(_as_stored()) if previous else [])

    def _regressions(whole: Mapping[str, str]) -> list[CoverageGap]:
        # A failed group's sections already carry their own gap.
        guarded = [key for key in regenerated if key not in failed_keys]
        return regression_gaps(plan, previous, whole, guarded) if previous else []

    def _as_stored() -> dict[str, str]:
        """The whole note as the steps after the repair store it (directive strip, citation
        clean-up, post-pass, ledger restore — the same calls, below), so a raw answer is never
        compared with a previous version those steps already shaped (TASK-1079 review M2)."""
        written = [key for key in regenerated if key in generated]
        mine: dict[str, str] = {}
        for key in written:
            text, _ = strip_repair_directives(generated[key])
            text, _ = strip_unknown_citations(plan, text)
            mine[key] = cite_segment_labels_only(plan, text)
        mine.update(postprocess_note(plan, mine, written).sections)
        restored, _ = restore_missing_facts(plan, {**preserved, **mine}, written)
        stored = {**preserved, **mine, **{key: restored[key] for key in written}}
        stored.update(mark_stale_doses(plan, stored, written)[0])
        stored.update(guard_indications(plan, stored, written, previous))
        rules = enforce_template_rules(plan, stored, written, template, dates=False)
        stored.update({key: rules[key] for key in written})
        return stored

    coverage = _check(0)
    repair_keys = gap_section_keys(plan, coverage)
    if not repair_keys and coverage.status == "unchecked":
        # No ledger to check against, but a regression still has its one repair.
        regressed = {g.section_key for g in coverage.gaps if is_regression_gap(g)}
        repair_keys = [h.key for h in plan.headings if h.key in regressed]
    repair_skipped: Literal["budget", "disabled"] | None = None
    if repair_keys and plan.coverage.repair_passes < 1:
        repair_skipped = "disabled"
    elif repair_keys and not allow_repair():
        repair_skipped = "budget"
    if repair_skipped is not None:
        # The coverage sent on carries the reason too, so review sees why the gaps stayed.
        coverage = coverage.model_copy(update={"repair_skipped": repair_skipped})
    if repair_keys and repair_skipped is None:
        drafts = {k: _repair_draft(plan, generated.get(k, "")) for k in repair_keys}
        repair = NoteCallRequest(
            call_id="repair",
            call_index=None,
            section_keys=tuple(repair_keys),
            system=system,
            user=_user(
                user_prefix,
                repair_directive(plan, _repair_view(coverage), repair_keys, drafts),
            ),
            max_tokens=max(
                call.max_tokens for call in plan.calls if set(call.section_keys) & set(repair_keys)
            ),
            kind="repair",
            response_format=section_response_format(repair_keys, plan.headings),
            # TASK-1049 F4 — the repair sends the SAME system prompt as every plan call, so it
            # carries the same gateway-verified claim; without it apps/text re-screened the whole
            # governed instruction as untrusted text on every repair.
            system_governance=_plan_governance(plan, repair_keys),
        )
        [repaired] = await asyncio.gather(_run(generate, repair, gate))
        records.append(repaired)
        if repaired.result is not None:
            answer = parse_answer(repaired.result.content, plan, repair.section_keys)
            for key in repair_keys:
                if key in answer.sections:
                    generated[key] = expand_citation_ranges(plan, answer.sections[key])
            coverage = _check(1)
        else:
            # The repair itself failed: the note keeps the gaps it had, and says one was tried.
            coverage = coverage.model_copy(update={"repair_passes": 1})

    # Repair instructions a section copied as its own text never reach the stored note. The note is
    # checked again without them: a fact they quoted with its label was never written, and is
    # reported missing; a gap says what was taken out.
    leaked = []
    for key in regenerated:
        if key in generated:
            generated[key], copied = strip_repair_directives(generated[key])
            if copied:
                leaked.append(key)
    if leaked:
        rechecked = _check(coverage.repair_passes)
        coverage = rechecked.model_copy(
            update={
                "status": "gaps",
                "repair_skipped": coverage.repair_skipped,
                "gaps": [*rechecked.gaps, *(directive_leak_gap(plan, key) for key in leaked)],
            }
        )

    if not any(_written(generated.get(key)) for key in regenerated):
        raise NotePlanEmptyNote(records)

    # A citation to a label no input carries never reaches the stored note; the coverage it was
    # checked with still reports it, and says it was removed.
    stripped: list[str] = []
    for key in regenerated:
        if key in generated:
            generated[key], removed = strip_unknown_citations(plan, generated[key])
            stripped.extend(label for label in removed if label not in stripped)
            # Block, encounter and fact-id citations were resolved for checking; the stored note
            # cites transcript, result and upload labels only.
            generated[key] = cite_segment_labels_only(plan, generated[key])
    coverage = mark_stripped_citations(coverage, stripped)

    # TASK-1074 items 4 + 5 — the deterministic post-pass (owner decision 2026-10-18): same-section
    # verbatim repeats collapse, a demographics section does not repeat another section's content,
    # and uncited history text in a current-visit section is labelled as the dated earlier record.
    written = [key for key in regenerated if key in generated]
    before = {**preserved, **generated}
    post = postprocess_note(plan, generated, written)
    generated.update(post.sections)
    # TASK-1076 item 3 — a critical fact the repair still left out (e2e r5 L3 B: the metformin
    # increase, the follow-up — only in the code-built Today box) is written into its home section
    # from the ledger, cited; then the coverage is settled on the note as it is stored.
    # TASK-1096 P1 (OD-1) — speech a restorer cannot state clinically is raised, not written.
    restore_gaps: list[CoverageGap] = []
    restored, _ = restore_missing_facts(
        plan, {**preserved, **generated}, written, gaps=restore_gaps
    )
    generated.update({key: restored[key] for key in written})
    # TASK-1079 r12 — what the previous version stated and the one repair still left out (e2e
    # r12b: "Sugars are high", a dated clinic record) is written back as that version wrote it,
    # when the sources still ground every word of it (``regen_guard.restore_lost_statements``).
    if previous:
        guarded = [key for key in written if key not in failed_keys]
        generated.update(
            restore_lost_statements(plan, previous, {**preserved, **generated}, guarded)
        )
    # TASK-1119 AC-7 — a write-back may have put a stopped drug back: the guard runs on what is stored.
    stopped_gaps: list[CoverageGap] = []
    stopped_drugs_out(plan, generated, written, _source_texts(plan)[0], stopped_gaps)
    # TASK-1121 — and another person's illness or a refused drug (a ledger row can restore either).
    third_party_out(plan, generated, written, stopped_gaps)
    # TASK-1122 — and a denied symptom; and what the stored note leaves of today's key changes.
    denied_findings_out(plan, generated, written, stopped_gaps)
    stopped_gaps = [gap for gap in stopped_gaps if gap not in post.gaps]
    stopped_gaps.extend(key_change_gaps(plan, {**preserved, **generated}, written))
    # TASK-1154 — and a vital no person can have, which stays as written for the clinician to verify.
    stopped_gaps.extend(vital_limit_gaps(plan, {**preserved, **generated}, written))
    # TASK-1079 r17 (F1, SAFETY) — a sentence the coverage check calls stale ("states metformin
    # 500 mg as current; this visit changed it to 1000 mg") after the repair and the write-backs is
    # marked as replaced in place (``stale_doses.py``), and the gap it raised closes.
    marked, closed_stale = mark_stale_doses(plan, {**preserved, **generated}, written)
    generated.update(marked)
    # TASK-1079 r17 (F6) — a drug written with the indication the sources tie to another drug
    # ("Increasing Metformin … for the blood pressure") gets its own, or none (``indications.py``).
    # TASK-1092 w4a D5 — on a regenerate, the indication the previous version gave the drug.
    generated.update(guard_indications(plan, generated, written, previous))
    # TASK-1092 w6a — the template's content rules (a today-only section carries only the current
    # encounter; the interval names its date) on the note as it is stored, before it is checked.
    ruled = enforce_template_rules(plan, {**preserved, **generated}, written, template, dates=False)
    generated.update({key: ruled[key] for key in written})
    ledger_report: dict[str, Any] | None = None
    ledger_gaps: list[CoverageGap] = []
    if ledger_first:
        rendered = apply_ledger_first(plan, {**preserved, **generated}, written)
        generated.update({key: rendered.sections[key] for key in written})
        ledger_report, ledger_gaps = rendered.report(), rendered.gaps
    coverage = settle_coverage(
        plan,
        coverage,
        before,
        {**preserved, **generated},
        written,
        [
            *post.gaps,
            *restore_gaps,
            *stopped_gaps,
            *record_left_in_today_only_gaps(plan, {**preserved, **generated}, written, template),
        ],
    )
    coverage = drop_closed_gaps(coverage, closed_stale)
    # TASK-1092 w4a F1 — without a fact ledger the coverage is never re-checked: its stale-dose
    # gaps are the stored note's.
    coverage = settle_unchecked_stale_doses(plan, coverage, {**preserved, **generated}, written)
    # TASK-1079 N2-C — the regressions of the note as it is stored (the repair and the post-pass
    # may have restored what the first pass lost).
    coverage = settle_regressions(coverage, _regressions({**preserved, **generated}))
    if ledger_gaps:
        coverage = coverage.model_copy(update={"gaps": [*coverage.gaps, *ledger_gaps]})

    # TASK-1092 w6a — "Every value carries its date": dated after the checks, which read the values
    # as this visit's (a dated sentence reads as an earlier record's to the coverage check).
    dated = enforce_template_rules(
        plan, {**preserved, **generated}, written, template, content=False
    )
    generated.update({key: dated[key] for key in written})
    # BUG-098 — the template's BULLETS form, last, so every check above read the sentences as written.
    generated.update(format_bullet_sections(plan, generated, written))

    # TASK-1069 P-5 — what still has no text after the repair is stored as the placeholder line.
    unwritten = tuple(key for key in failed_keys if not _written(generated.get(key)))
    for key in unwritten:
        generated[key] = SECTION_NOT_GENERATED_MARKER

    # The finalizer output keeps its `{case_note, redactions, sources}` shape: `sources` are the
    # labels each regenerated section's STORED text cites, `redactions` one `{text: "", label}` per
    # placeholder the merged note carries — the label only, never the value it replaced.
    case_note = merge_sections(plan, generated, preserved)
    coverage = with_laterality_flags(coverage, case_note, plan)
    # BUG-440: set last, because the checks above rebuild the report.
    prompt_sources = _prompt_sources(plan)
    coverage = coverage.model_copy(update={"prompt_sources": prompt_sources})
    logger.info(
        "harness.note_plan.prompt_sources",
        consultation_id=plan.consultation_id,
        plan_id=plan.plan_id,
        encounters=[encounter.model_dump() for encounter in prompt_sources.encounters],
        result_count=prompt_sources.result_count,
        attachment_transcript_count=prompt_sources.attachment_transcript_count,
    )
    document = {
        "case_note": case_note,
        "redactions": [{"text": "", "label": label} for label in redaction_placeholders(case_note)],
        "sources": merge_sources(
            plan,
            {key: stored_source_labels(generated[key]) for key in regenerated if key in generated},
        ),
    }
    return NotePlanExecution(
        document=document,
        coverage=coverage,
        records=records,
        regenerated_keys=regenerated,
        repair_skipped=repair_skipped,
        failed_section_keys=unwritten,
        ledger_first=ledger_report,
    )


def _prompt_sources(plan: NotePlanV1) -> CoveragePromptSources:
    """BUG-440: the ids and counts of what the plan put in the prompt, and nothing else of it."""
    return CoveragePromptSources(
        encounters=[
            CoverageEncounterSource(
                seq=encounter.seq,
                segment_count=encounter.segment_count,
                rendered=encounter.rendered,
            )
            for encounter in plan.sources.encounters
        ],
        result_count=len(plan.sources.results),
        attachment_transcript_count=len(plan.sources.attachment_transcripts),
    )


def section_not_generated_gap(plan: NotePlanV1, section_key: str) -> CoverageGap:
    """TASK-1069 P-5 — the gap that says a section's group failed and nothing wrote it."""
    return CoverageGap(
        kind="ungrounded",
        section_key=section_key,
        detail=(
            f"{plan.heading_title(section_key)} could not be generated: its section group failed "
            "after a retry. Regenerate this section before signing."
        ),
    )


def last_encounter_seq(plan: NotePlanV1) -> int | None:
    seqs = [encounter.seq for encounter in plan.sources.encounters]
    return max(seqs) if seqs else None


def call_run_stats(plan: NotePlanV1, request: NoteCallRequest) -> dict[str, Any]:
    """The run-record keys a plan call's LLM_CALL step carries (ids and numbers only)."""
    stats: dict[str, Any] = {
        "activity_kind": (
            ACTIVITY_NOTE_REPAIR if request.kind == "repair" else ACTIVITY_NOTE_SECTION_GROUP
        ),
        "plan_id": plan.plan_id,
        "budget_strategy": plan.budget.strategy,
        "call_count": len(plan.calls),
        "context_window": plan.budget.context_window,
        "max_tokens": request.max_tokens,
    }
    if request.call_index is not None:
        stats["call_index"] = request.call_index
    seq = last_encounter_seq(plan)
    if seq is not None:
        stats["encounter_seq"] = seq
    return stats


def note_run_stats(plan: NotePlanV1, execution: NotePlanExecution) -> dict[str, Any]:
    """The note-level run record (NOTE_GENERATE / NOTE_SECTION_REGEN) — ids and numbers only.

    The caller adds ``context_item_id`` / ``output_version`` once the note is persisted."""
    stats: dict[str, Any] = {
        "activity_kind": (
            ACTIVITY_NOTE_SECTION_REGEN if plan.mode == "section_regen" else ACTIVITY_NOTE_GENERATE
        ),
        "plan_id": plan.plan_id,
        "budget_strategy": plan.budget.strategy,
        "call_count": len(plan.calls),
        "context_window": plan.budget.context_window,
        "coverage_status": execution.coverage.status,
        "coverage_gap_count": len(execution.coverage.gaps),
        "repair_passes": execution.coverage.repair_passes,
    }
    if execution.repair_skipped is not None:
        stats["repair_skipped"] = execution.repair_skipped
    if execution.failed_section_keys:
        stats["failed_group_count"] = sum(
            1 for r in execution.records if r.error is not None and r.request.kind == "call"
        )
        stats["failed_section_count"] = len(execution.failed_section_keys)
    seq = last_encounter_seq(plan)
    if seq is not None:
        stats["encounter_seq"] = seq
    return stats


def summed_usage(records: Sequence[NoteCallRecord]) -> dict[str, Any]:
    """Token usage summed over every call that answered (the per-run budget reads it)."""
    totals: dict[str, int] = {}
    for record in records:
        if record.result is None:
            continue
        for key, value in (record.result.usage or {}).items():
            if isinstance(value, int) and not isinstance(value, bool):
                totals[key] = totals.get(key, 0) + value
    return dict(totals)
