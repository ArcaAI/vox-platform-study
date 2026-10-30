"""Groundedness inferential sensor — per-statement entailment via the shared judge.

Semantic counterpart to the deterministic provenance sensors: every STATEMENT of the
generated note (its sentences / bullets, :func:`groundedness_claims`, TASK-1107 OD-4 —
not the NER-span ``citationsMap`` claims, which assert nothing a judge can entail) is
entailment-checked against (the consultation transcript ∪ the evidence of the entity
claims it contains) using the calibrated, constructor-agnostic
:class:`~harness.eval.judge.base.JudgeClient` (passed per-call to :meth:`arun`, so
the Temporal activity builds it once and fans it out). ``score`` is the grounded
fraction; ``passed`` is ``score >= threshold`` (the threshold is injected at
construction, mirroring the computational sensors); ``claims_flagged`` lists the
ungrounded claim ids.

It additionally derives a **RAG triad** — *context-relevance* (was grounding
context actually attached), *groundedness* (the judge-entailment fraction), and
*answer-relevance* (does the note assert content) — and stashes ``rag_triad_score``
+ the breakdown + the offending SOAP ``sections`` in ``details`` so the later
persistence phase can write ``ragTriadScore`` and a regen can target the right
sections. A judge-backend failure returns :func:`degraded_result` (never an
auto-PASS, never an exception into the durable loop). A verdict the judge's answer
holds no decision for (cut off by its output budget, or no JSON at all) is UNDETERMINED
(TASK-1107 lane E2): it is neither grounded nor ungrounded, is never cached, is reported in
``details["undetermined"]`` and is left out of the grounded fraction; a pass in which NO
statement could be decided degrades. A regen targets the statement's template ``sectionKey``
when it carries one, else its SOAP section. An empty premise (the run carries no
transcript) makes no judge call and degrades with a named reason: a judge asked to
entail against nothing can only answer "unsupported", which reads as a hallucinated note.
"""

from __future__ import annotations

import asyncio
import contextlib
import inspect
from collections.abc import Awaitable, Callable
from typing import Any

from harness.eval.jsonio import loads_json
from harness.eval.judge.base import JudgeClient
from harness.sensors.base import SensorContext, SensorResult, dedupe
from harness.sensors.inferential.base import degraded_result
from harness.sensors.inferential.entailment_batch import (
    batch_entailment_messages,
    chunk,
    parse_batch_verdicts,
)
from harness.sensors.inferential.verdict_cache import (
    VerdictCache,
    cached_verdict,
    claim_verdict_key,
    sensor_identity,
)
from harness.services.provenance import build_statement_claims

NAME = "groundedness"

# Invoked AS EACH per-claim verdict resolves, so
# the activity can stream it live: ``on_claim(claim_ref, supported)``. Best-effort —
# the sensor swallows any callback error so a broken live feed never degrades the pass.
# ``supported`` is ``None`` for an UNDETERMINED verdict (the judge's answer held no decision).
ClaimVerdictCallback = Callable[[str, bool | None], Awaitable[None]]

# SOAP full-name -> single-letter section code (matches provenance + the aggregator's
# DEFAULT_SOAP_SECTIONS so an emitted ``sections`` entry can drive a targeted regen).
_SOAP_CODES = {"subjective": "S", "objective": "O", "assessment": "A", "plan": "P"}

_SYSTEM_PROMPT = (
    "You are a meticulous clinical fact-checking judge. Decide whether the HYPOTHESIS "
    "(a statement taken from a generated clinical note) is fully supported by the PREMISE "
    "(the source consultation transcript and any cited evidence). The hypothesis is "
    "supported only if every clinical assertion in it is stated in, or directly entailed "
    "by, the premise; unstated or contradicted assertions are NOT supported. Respond ONLY "
    'with a JSON object: {"supported": true} or {"supported": false}.'
)


# The one-field verdict the per-claim call asks for (TASK-1107 F5). Sent as a `json_schema`
# response format by a judge transport that takes a per-call schema; parsing stays tolerant.
VERDICT_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {"supported": {"type": "boolean"}},
    "required": ["supported"],
    "additionalProperties": False,
}
# Output budget of one verdict call. `{"supported": true}` is ~8 tokens; the headroom covers an
# engine that still reasons despite the off switch (LM Studio was measured at ~300 tokens per
# verdict, gemma up to ~500) without the 8192-token generic judge budget a runaway call could
# spend. TASK-1107 lane E2 keeps the cap and makes a verdict it still cuts off UNDETERMINED
# rather than ungrounded: a bigger cap only moves where a runaway is cut, and pays for it on
# every call.
VERDICT_MAX_TOKENS = 1024

EMPTY_PREMISE_REASON = "groundedness premise unavailable: the run carries no transcript"
UNDETERMINED_REASON = (
    "groundedness verdicts undetermined: the judge returned no decidable verdict for any statement"
)


def groundedness_claims(ctx: SensorContext) -> list[dict[str, Any]]:
    """The statements this sensor judges: the note's sentences (TASK-1107 OD-4).

    Built from ``note_text`` (else the parsed sections); ``citationsMap`` stays the NER-span
    claim set of its other consumers. The live assurance feed counts these.
    """
    return build_statement_claims(ctx.note_blob())


def _verdict_kwargs(judge: JudgeClient) -> dict[str, Any]:
    """The per-call verdict schema + budget, for a judge whose ``complete`` takes them.

    Only the OpenAI-compatible transport does today; every other judge (Azure, Bedrock, a test
    stub) is called exactly as before.
    """
    try:
        params = inspect.signature(judge.complete).parameters
    except (TypeError, ValueError):
        return {}
    if "response_schema" in params and "max_tokens" in params:
        return {"response_schema": VERDICT_SCHEMA, "max_tokens": VERDICT_MAX_TOKENS}
    return {}


def _claim_ref(claim: dict[str, Any]) -> str:
    """Stable claim reference (id, else text) used for flagged-claim lists."""
    return str(claim.get("id") or claim.get("text") or "<unknown-claim>")


def _section_target(claim: dict[str, Any]) -> str:
    """What a regen of this claim targets: its template ``sectionKey``, else its SOAP code."""
    key = str(claim.get("sectionKey") or "").strip()
    return key or _section_code(claim.get("section"))


def _section_code(raw: Any) -> str:
    """Normalize a claim ``section`` to an S/O/A/P code (``""`` if unknown)."""
    section = str(raw or "").strip()
    if not section:
        return ""
    code = _SOAP_CODES.get(section.lower(), section.upper())
    return code if code in {"S", "O", "A", "P"} else ""


def _evidence_quotes(claim: dict[str, Any]) -> list[str]:
    out: list[str] = []
    for ev in claim.get("evidence") or []:
        if isinstance(ev, dict):
            quote = ev.get("quote")
            if quote:
                out.append(str(quote))
    return out


def _premise(ctx: SensorContext, claim: dict[str, Any]) -> str:
    """Build the entailment premise: the transcript ∪ this claim's evidence quotes."""
    parts: list[str] = []
    if ctx.transcript_text.strip():
        parts.append(ctx.transcript_text)
    parts.extend(_evidence_quotes(claim))
    return "\n\n".join(parts)


def _entailment_messages(premise: str, hypothesis: str) -> list[dict[str, str]]:
    return [
        {"role": "system", "content": _SYSTEM_PROMPT},
        {"role": "user", "content": f"PREMISE:\n{premise}\n\nHYPOTHESIS:\n{hypothesis}"},
    ]


def _is_supported(raw: str) -> bool:
    """Parse a judge verdict into a boolean (tolerant of reasoning-wrapped JSON).

    Raises ``ValueError`` when the answer holds no JSON object (cut off, or prose only) — the
    per-claim path reads that as UNDETERMINED."""
    obj = loads_json(raw)  # raises ValueError when no JSON object is present
    if not isinstance(obj, dict):
        return False
    value = obj.get("supported", obj.get("grounded", obj.get("entailed")))
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        return value.strip().lower() in {"true", "yes", "supported", "grounded", "entailed"}
    return False


def _vacuous_pass() -> SensorResult:
    """No claims to verify -> vacuously grounded (citation_presence owns the
    'note but no claims' degradation, so groundedness need not duplicate it)."""
    return SensorResult(
        name=NAME,
        score=1.0,
        passed=True,
        details={
            "total": 0,
            "grounded": 0,
            "ungrounded": [],
            "undetermined": [],
            "rag_triad_score": 1.0,
            "rag_triad": {"context_relevance": 1.0, "groundedness": 1.0, "answer_relevance": 1.0},
            "sections": [],
        },
    )


class GroundednessSensor:
    """Score = entailed claims / total claims, via the injected judge.

    ``batch_size``: with ``<= 1`` the sensor keeps the legacy
    one-call-per-claim path byte-for-byte; with ``>= 2`` it states the shared
    transcript premise ONCE and labels claims in ``ceil(N / batch_size)`` JSON-array
    calls fired concurrently — far fewer long-prefill judge calls. Both paths feed
    the identical aggregation, so a consistent judge yields identical verdicts; the
    array parser degrades any ambiguous item to *ungrounded* (never looser).
    """

    name = NAME

    def __init__(self, threshold: float = 0.8, batch_size: int = 1) -> None:
        self.threshold = threshold
        self.batch_size = batch_size

    async def arun(
        self,
        ctx: SensorContext,
        *,
        judge: JudgeClient,
        on_claim: ClaimVerdictCallback | None = None,
        verdict_cache: VerdictCache | None = None,
        claims: list[dict[str, Any]] | None = None,
    ) -> SensorResult:
        """``claims`` (TASK-1107): the statements to judge, when the caller built them — the
        inferential activity builds them from the raw note and gates them on the judge's PHI
        egress transport, since ``ctx.note_text`` is cleared for the safety peer only. Absent
        ⇒ :func:`groundedness_claims` of ``ctx``."""
        claims = groundedness_claims(ctx) if claims is None else claims
        if not claims:
            return _vacuous_pass()
        if not ctx.transcript_text.strip():
            return degraded_result(NAME, EMPTY_PREMISE_REASON)

        verdicts: dict[str, bool] | dict[str, bool | None]
        try:
            if self.batch_size and self.batch_size > 1:
                # Batching is the env-gated, clinically-rejected path: no live feed, and the
                # per-claim cache is not applied to its (different) framing.
                verdicts = await self._verdicts_batched(ctx, claims, judge=judge)
            else:
                verdicts = await self._verdicts_per_claim(
                    ctx, claims, judge=judge, on_claim=on_claim, verdict_cache=verdict_cache
                )
        except Exception as exc:  # noqa: BLE001 — backend failure degrades, never raises
            return degraded_result(NAME, f"groundedness judge unavailable: {exc}")

        return self._aggregate(ctx, claims, verdicts)

    async def _verdicts_per_claim(
        self,
        ctx: SensorContext,
        claims: list[dict[str, Any]],
        *,
        judge: JudgeClient,
        on_claim: ClaimVerdictCallback | None = None,
        verdict_cache: VerdictCache | None = None,
    ) -> dict[str, bool | None]:
        """One focused judge call per claim, fired CONCURRENTLY.

        Each call sends the byte-identical single-claim prompt the serial path used —
        so verdicts are framing-equivalent to today's production loop (unlike claim
        *batching*, which changes the judge's framing and can loosen a borderline
        verdict). The only speedup source is concurrency: ``asyncio.gather`` over the
        per-endpoint governor lets LM Studio's continuous batching + shared-transcript
        prefix-KV cache overlap the calls. Verdict keyed by claim ref; a backend error
        propagates to ``arun`` (degrade), an unparseable verdict is ``None``
        (UNDETERMINED).

        When ``verdict_cache`` is provided, each claim's verdict is keyed on
        the EXACT judge input (post-clean claim text + premise + sensor/judge identity); a
        HIT reuses the cached boolean (no judge call), a MISS re-judges (conservative) and
        populates. The cached boolean is byte-identical to a fresh judgement and feeds
        the unchanged aggregation below — so a cached pass yields the identical SensorResult.
        """
        identity = sensor_identity(NAME, _SYSTEM_PROMPT, judge.model)
        verdict_kwargs = _verdict_kwargs(judge)

        async def _verdict(claim: dict[str, Any]) -> tuple[str, bool | None] | None:
            hypothesis = str(claim.get("text") or "").strip()
            if not hypothesis:
                return None  # empty claim asserts nothing -> aggregated as grounded
            premise = _premise(ctx, claim)
            key = claim_verdict_key(claim_text=hypothesis, premise=premise, judge_identity=identity)

            async def _judge_once() -> bool | None:
                raw = await judge.complete(
                    _entailment_messages(premise, hypothesis),
                    json_mode=True,
                    temperature=0.0,
                    **verdict_kwargs,
                )
                try:
                    return _is_supported(raw)
                except ValueError:
                    return None  # no decision in the answer (cut off) -> UNDETERMINED

            supported = await cached_verdict(verdict_cache, key=key, compute=_judge_once)
            ref = _claim_ref(claim)
            # Live feed: stream this verdict the moment it resolves (hit or miss). Best-effort
            # — a callback failure must never change the verdict or degrade the pass.
            if on_claim is not None:
                with contextlib.suppress(Exception):
                    await on_claim(ref, supported)
            return ref, supported

        pairs = await asyncio.gather(*(_verdict(c) for c in claims))
        return {ref: supported for pair in pairs if pair is not None for ref, supported in (pair,)}

    async def _verdicts_batched(
        self, ctx: SensorContext, claims: list[dict[str, Any]], *, judge: JudgeClient
    ) -> dict[str, bool]:
        """Few JSON-array calls over the shared transcript premise, run concurrently.

        Each claim carries its own evidence quotes inline so per-claim semantics are
        preserved; verdicts are keyed by claim ref and merged across groups.
        """
        premise = ctx.transcript_text
        verifiable = [c for c in claims if str(c.get("text") or "").strip()]
        groups = chunk(verifiable, self.batch_size)

        async def _run_group(group: list[dict[str, Any]]) -> dict[str, bool]:
            items = [
                {
                    "id": _claim_ref(c),
                    "hypothesis": str(c.get("text") or "").strip(),
                    "evidence": _evidence_quotes(c),
                }
                for c in group
            ]
            ids = [str(it["id"]) for it in items]
            raw = await judge.complete(
                batch_entailment_messages(premise, items), json_mode=True, temperature=0.0
            )
            return parse_batch_verdicts(raw, ids)

        verdict_maps = await asyncio.gather(*(_run_group(g) for g in groups))
        verdicts: dict[str, bool] = {}
        for verdict_map in verdict_maps:
            verdicts.update(verdict_map)
        return verdicts

    def _aggregate(
        self,
        ctx: SensorContext,
        claims: list[dict[str, Any]],
        verdicts: dict[str, bool] | dict[str, bool | None],
    ) -> SensorResult:
        """Fold per-claim verdicts (in claim order) into the RAG-triad result.

        A claim is grounded iff it has no hypothesis (asserts nothing) or its verdict
        is ``True``; a missing verdict is conservative ungrounded; a ``None`` verdict is
        UNDETERMINED and left out of the grounded fraction (a pass with nothing decided
        degrades). *Context relevance* is the fraction of claims judged against a non-empty
        premise (TASK-1107: a statement's premise is the whole source set, so this is 1.0 once
        the empty-premise guard passed).
        """
        grounded: list[str] = []
        ungrounded: list[str] = []
        undetermined: list[str] = []
        ungrounded_sections: list[str] = []
        for claim in claims:
            ref = _claim_ref(claim)
            hypothesis = str(claim.get("text") or "").strip()
            if hypothesis and ref in verdicts and verdicts[ref] is None:
                undetermined.append(ref)
                continue
            if not hypothesis or verdicts.get(ref, False):
                grounded.append(ref)
                continue
            ungrounded.append(ref)
            target = _section_target(claim)
            if target:
                ungrounded_sections.append(target)

        total = len(claims)
        decided = total - len(undetermined)
        if decided == 0:
            return degraded_result(NAME, UNDETERMINED_REASON)
        groundedness = len(grounded) / decided
        context_relevance = sum(1 for c in claims if _premise(ctx, c).strip()) / total
        answer_relevance = sum(1 for c in claims if str(c.get("text") or "").strip()) / total
        rag_triad_score = (context_relevance + groundedness + answer_relevance) / 3
        sections = sorted(set(ungrounded_sections))

        return SensorResult(
            name=NAME,
            score=groundedness,
            passed=groundedness >= self.threshold,
            claims_flagged=dedupe(ungrounded),
            details={
                "total": total,
                "grounded": len(grounded),
                "ungrounded": dedupe(ungrounded),
                "undetermined": dedupe(undetermined),
                "rag_triad_score": round(rag_triad_score, 6),
                "rag_triad": {
                    "context_relevance": round(context_relevance, 6),
                    "groundedness": round(groundedness, 6),
                    "answer_relevance": round(answer_relevance, 6),
                },
                "sections": sections,
            },
        )
