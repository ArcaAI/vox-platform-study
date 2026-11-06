"""A named guard model, run on cases in memory (TASK-1161).

The gateway calls this once for the current selection and once for the draft, so a platform admin
sees both side by side. Both go through the same path: the model's own row by slug, not the routing
row, which is what lets a draft run before anything is saved.

* **Never pass by default.** A window the model refused, an unreachable peer, a task the row does
  not declare and an unparseable answer are all ``not_judged``, counted apart from caught and false
  flags (AC-14). Across a case's windows, worst wins: flag, then not_judged, then pass.
* **Residency is the caller's statement** (AC-9). `apps/nlp` loads an unknown model lazily, so a
  draft the caller did not state as resident never reaches it. The capacity check is the gateway's.
* **The draft's own threshold** (AC-16): the request's, then the row's. It rides each task's
  ``cls_threshold``, the key both runtimes read first and the key apply writes, so the row's own
  value cannot outrank it. With no draft threshold the wire is the live one. A threshold GLiNER2
  cannot honour (a single-label task) is refused at the gateway. The row's flag floors apply as they
  do live, through `SafetyAnalyzer`.
* **Shares nothing with live traffic.** No cache, no record, no breaker: a failing draft must not
  open the breaker live screening depends on.
* **The model alone.** The deterministic PII rules are off here, so a PII result is the model's.

Cases run one at a time, and a case's windows run together, so ``latencyMs`` is a case's own time
and not its wait behind other cases.
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Final, cast

from fastapi import HTTPException

from guardrail.core.dependencies import (
    _judge_geometry,
    _row_policy,
    _taxonomy,
    resolve_screen_policy,
    window_geometry_of,
)
from guardrail.core.errors import REASON_ENGINE_ERROR, GuardrailUndeterminedError
from guardrail.core.logging import get_logger
from guardrail.core.tenant_config import _SLUG_TASK_KEY_PREFIX, TenantConfigUnavailableError
from guardrail.services import judge_protocols as jp
from guardrail.services.external_nlp_client import NlpGuardClient, NlpInputRefusedError
from guardrail.services.judge_runner import (
    JudgeWindow,
    build_judge_runner_for_app,
    window_region_key,
)
from guardrail.services.safety_analyzer import (
    _DEFAULT_BENIGN,
    INJECTION_TASKS,
    PROMPT_SAFETY_TASKS,
    InjectionRoute,
    SafetyAnalyzer,
    SafetyPolicy,
)
from guardrail.services.windowing import iter_windows

logger = get_logger(__name__)

TASK_KEY_SAFETY: Final = "guardrail.safety"
TASK_KEY_INJECTION: Final = "guardrail.injection"
PII_TASK_KEYS: Final = frozenset({"guardrail.pii", "guardrail.pii.spans"})
#: The moderation task names each classifier route answers.
CLASSIFIER_TASKS: Final[Mapping[str, tuple[str, ...]]] = {
    TASK_KEY_SAFETY: PROMPT_SAFETY_TASKS,
    TASK_KEY_INJECTION: INJECTION_TASKS,
}
#: Routing task key → the judge lane it elects.
JUDGE_TASK_LANES: Final[Mapping[str, str]] = {
    jp.lane_task_key(lane): lane for lane in jp.GUARDRAIL_JUDGE_LANES
}
GUARD_TASK_KEYS: Final = frozenset({*CLASSIFIER_TASKS, *PII_TASK_KEYS, *JUDGE_TASK_LANES})

REASON_INPUT_REFUSED: Final = "INPUT_REFUSED"
REASON_MODEL_TASK_UNSUPPORTED: Final = "MODEL_TASK_UNSUPPORTED"
REASON_MODEL_NO_ANSWER: Final = "MODEL_NO_ANSWER"
REASON_BELOW_FLAG_FLOOR: Final = "BELOW_FLAG_FLOOR"

_SEVERITY: Final[Mapping[str, int]] = {"pass": 0, "not_judged": 1, "flag": 2}


@dataclass(frozen=True)
class Answer:
    """One window's verdict. ``reason`` says why it was not judged, or what shaped a pass."""

    outcome: str
    label: str | None = None
    score: float | None = None
    reason: str | None = None


def _not_judged(reason: str) -> Answer:
    return Answer("not_judged", reason=reason)


#: Answers a case's window texts, in order. Never raises for a model's failure.
AskWindows = Callable[[Sequence[str]], Awaitable[list[Answer]]]


async def require_draft_model(
    app_state: Any, tenant_id: str, model_slug: str, resident: bool
) -> Any:
    """The draft's model row, or the refusal. Residency is checked first, so a refusal costs no read."""
    if not resident:
        raise HTTPException(
            status_code=409, detail={"code": "MODEL_NOT_RESIDENT", "modelSlug": model_slug}
        )
    resolver = getattr(app_state, "tenant_config_resolver", None)
    try:
        cfg = (
            await resolver.resolve(tenant_id, f"{_SLUG_TASK_KEY_PREFIX}{model_slug}")
            if resolver is not None
            else None
        )
    except TenantConfigUnavailableError as exc:
        raise HTTPException(
            status_code=503, detail={"code": "GUARD_MODEL_UNREADABLE", "modelSlug": model_slug}
        ) from exc
    if cfg is None or not getattr(cfg, "model", None):
        raise HTTPException(
            status_code=404, detail={"code": "GUARD_MODEL_NOT_FOUND", "modelSlug": model_slug}
        )
    return cfg


def _client(
    app_state: Any,
    tenant_id: str,
    cfg: Any,
    policy: Any,
    *,
    model_path: str | None,
    threshold: float,
    labels: list[str] | None = None,
) -> NlpGuardClient:
    settings = app_state.settings
    budgets = [policy.nlp_deadline_seconds, policy.classifier_timeout_seconds]
    return NlpGuardClient(
        base_url=settings.nlp_url,
        service_token=settings.peer_service_token(settings.service_token),
        http_client=app_state.http_client,
        tenant_id=tenant_id,
        model_id=cfg.model,
        model_path=model_path,
        labels=labels,
        threshold=threshold,
        library_name=getattr(cfg, "library_name", None),
        timeout_s=min(float(budget) for budget in budgets if budget),
    )


def _row_threshold(taxonomy: Mapping[str, Any], default: float) -> float:
    value = taxonomy.get("threshold")
    usable = isinstance(value, (int, float)) and not isinstance(value, bool)
    return float(cast("float", value)) if usable else default


def _task_specs(
    cfg: Any, names: Sequence[str], threshold: float | None
) -> dict[str, dict[str, Any]]:
    """The declared specs of ``names``, each a copy: the row's own blob is never written to."""
    declared = _taxonomy(cfg).get("tasks")
    specs = {
        name: dict(declared[name])
        for name in names
        if isinstance(declared, dict)
        and isinstance(declared.get(name), dict)
        and declared[name].get("labels")
    }
    if threshold is not None:
        for spec in specs.values():
            spec["cls_threshold"] = threshold
    return specs


def _classified(analyzer: SafetyAnalyzer, names: Sequence[str], answer: Any) -> Answer:
    """One classify answer as a verdict. A task the model left unanswered is not a pass."""
    flagged: list[str] = []
    scores: list[float] = []
    for name in names:
        value = answer.labels.get(name)
        if value is None:
            return _not_judged(REASON_MODEL_NO_ANSWER)
        benign = analyzer.benign_labels_for(name)
        labels = [value] if isinstance(value, str) else [str(item) for item in value]
        flagged.extend(label for label in labels if label.lower() not in benign)
        scores.extend(
            score
            for label, score in (answer.scores.get(name) or {}).items()
            if label.lower() not in benign
        )
    score = max(scores, default=None)
    if flagged:
        return Answer("flag", label=flagged[0], score=score)
    return Answer(
        "pass", score=score, reason=REASON_BELOW_FLAG_FLOOR if answer.below_floor else None
    )


def _classifier(
    app_state: Any,
    tenant_id: str,
    task_key: str,
    cfg: Any,
    *,
    model_path: str | None,
    threshold: float | None,
) -> Callable[[str], Awaitable[Answer]] | None:
    """Asks one window on a moderation route, or ``None`` when the row does not declare the task."""
    specs = _task_specs(cfg, CLASSIFIER_TASKS[task_key], threshold)
    if not specs:
        return None
    taxonomy = _taxonomy(cfg)
    policy = _row_policy(cfg)
    declared_benign = taxonomy.get("benignLabels")
    benign = (
        frozenset(str(label).lower() for label in declared_benign)
        if isinstance(declared_benign, list) and declared_benign
        else _DEFAULT_BENIGN
    )
    decided = (
        threshold
        if threshold is not None
        else _row_threshold(taxonomy, SafetyPolicy.classification_threshold)
    )
    client = _client(
        app_state, tenant_id, cfg, policy, model_path=model_path, threshold=decided
    )
    if task_key == TASK_KEY_INJECTION:
        analyzer = SafetyAnalyzer(
            SafetyPolicy(),
            injection=InjectionRoute(
                tasks=specs,
                benign_labels=benign,
                client=client,
                flag_score_floor=policy.injection_flag_score_floor,
            ),
        )
    else:
        analyzer = SafetyAnalyzer(
            SafetyPolicy(
                tasks=specs,
                benign_labels=benign,
                classification_threshold=decided,
                task_flag_score_floors=policy.task_flag_score_floors,
            ),
            safety_client=client,
        )
    names = tuple(specs)

    async def ask(text: str) -> Answer:
        return _classified(analyzer, names, await analyzer.classify_tasks_scored(names, text))

    return ask


def _pii(
    app_state: Any,
    tenant_id: str,
    cfg: Any,
    *,
    model_path: str | None,
    threshold: float | None,
) -> Callable[[str], Awaitable[Answer]] | None:
    """Asks one window for PII spans, or ``None`` when the row declares no labels."""
    taxonomy = _taxonomy(cfg)
    labels = taxonomy.get("labels")
    if not isinstance(labels, list) or not labels:
        return None
    client = _client(
        app_state,
        tenant_id,
        cfg,
        _row_policy(cfg),
        model_path=model_path,
        labels=[str(label) for label in labels],
        threshold=(
            threshold
            if threshold is not None
            else _row_threshold(taxonomy, SafetyPolicy.pii_threshold)
        ),
    )

    async def ask(text: str) -> Answer:
        spans = await client.extract_pii_entities(text)
        if not spans:
            return Answer("pass")
        scored = [span.score for span in spans if span.has_score]
        return Answer("flag", label=spans[0].label, score=max(scored, default=None))

    return ask


async def _guarded(ask: Callable[[str], Awaitable[Answer]], text: str) -> Answer:
    """One window's answer. A failure is that window's ``not_judged``, never the request's."""
    try:
        return await ask(text)
    except NlpInputRefusedError:
        return _not_judged(REASON_INPUT_REFUSED)
    except GuardrailUndeterminedError as exc:
        return _not_judged(exc.reason)
    except Exception as exc:  # noqa: BLE001 — a dry run reports a failure, it does not 500 on one
        logger.warning("guardrail.models.dry_run_failed", error=type(exc).__name__)
        return _not_judged(REASON_ENGINE_ERROR)


def _window_asker(ask: Callable[[str], Awaitable[Answer]], concurrency: int) -> AskWindows:
    semaphore = asyncio.Semaphore(max(1, concurrency))

    async def bounded(text: str) -> Answer:
        async with semaphore:
            return await _guarded(ask, text)

    async def ask_windows(texts: Sequence[str]) -> list[Answer]:
        return list(await asyncio.gather(*(bounded(text) for text in texts)))

    return ask_windows


async def _judge_asker(app_state: Any, tenant_id: str, task_key: str, cfg: Any) -> AskWindows:
    lane = JUDGE_TASK_LANES[task_key]
    outbound = lane in jp.OUTBOUND_SAFETY_LANES
    runner = await build_judge_runner_for_app(
        app_state, tenant_id, dry_run=True, draft_model=cfg
    )

    async def ask_windows(texts: Sequence[str]) -> list[Answer]:
        keys = [window_region_key("case", index) for index in range(len(texts))]
        verdicts = await runner.judge(
            tenant_id=tenant_id,
            direction="outbound" if outbound else "inbound",
            lanes=[lane],
            windows=[
                JudgeWindow(region_key=key, text=text, items=())
                for key, text in zip(keys, texts, strict=True)
            ],
            mode="response" if outbound else "prompt",
        )
        answers: list[Answer] = []
        for key in keys:
            verdict = verdicts.get((lane, key))
            if verdict is None:
                answers.append(_not_judged(REASON_MODEL_NO_ANSWER))
            elif verdict.verdict == "undetermined":
                answers.append(_not_judged(verdict.category or REASON_MODEL_NO_ANSWER))
            elif verdict.verdict == "flag":
                answers.append(Answer("flag", label=verdict.category, score=verdict.confidence))
            else:
                answers.append(Answer("pass", score=verdict.confidence))
        return answers

    return ask_windows


def _worst(answers: Sequence[Answer]) -> Answer:
    """A case's verdict: its worst window, carrying the highest score any window reported."""
    worst = max(answers, key=lambda answer: _SEVERITY[answer.outcome])
    scores = [answer.score for answer in answers if answer.score is not None]
    return Answer(worst.outcome, worst.label, max(scores, default=None), worst.reason)


async def run_model_dry_run(
    app_state: Any,
    tenant_id: str,
    task_key: str,
    cfg: Any,
    cases: Sequence[tuple[str, str]],
    *,
    model_path: str | None = None,
    threshold: float | None = None,
) -> list[dict[str, Any]]:
    """One result per ``(caseId, text)``, in order. Persists nothing."""
    screen_policy = await resolve_screen_policy(app_state, tenant_id)
    ask_windows: AskWindows | None
    if task_key in JUDGE_TASK_LANES:
        geometry = _judge_geometry(app_state, screen_policy)
        ask_windows = await _judge_asker(app_state, tenant_id, task_key, cfg)
    else:
        geometry = window_geometry_of(screen_policy)
        ask = (
            _pii(app_state, tenant_id, cfg, model_path=model_path, threshold=threshold)
            if task_key in PII_TASK_KEYS
            else _classifier(
                app_state, tenant_id, task_key, cfg, model_path=model_path, threshold=threshold
            )
        )
        ask_windows = _window_asker(ask, geometry.concurrency) if ask is not None else None

    results: list[dict[str, Any]] = []
    for case_id, text in cases:
        started = time.monotonic()
        if ask_windows is None:
            answer = _not_judged(REASON_MODEL_TASK_UNSUPPORTED)
        else:
            windows = [chunk for _, chunk in iter_windows(text, geometry.size, geometry.overlap)]
            answer = _worst(await ask_windows(windows))
        results.append(
            {
                "caseId": case_id,
                "outcome": answer.outcome,
                "label": answer.label,
                "score": answer.score,
                "latencyMs": int((time.monotonic() - started) * 1000),
                "reason": answer.reason,
            }
        )
    return results
