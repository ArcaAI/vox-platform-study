"""Content-safety POLICY over the delegated `apps/nlp` executor.

This is what is LEFT of `providers/gliner.py` after the weights moved out: the
half that decides things. It owns

* which moderation TASKS a `guardrail_type` runs,
* how nlp's per-task labels collapse into guardrail's `safe`/`issues`/`confidence`
  verdict shape,
* the fail-closed posture,

and it owns NO model id and NO label set. Both arrive from the registry
(`AiRoutingPolicy` ⋈ `AiModel`, tenant row first and SYSTEM as the platform
fallback) and reach this object through :class:`SafetyPolicy`.

Two DIFFERENT models back it, deliberately (owner directive 2026-08-19):

| Task key            | Model                                        | What it answers          |
|---------------------|----------------------------------------------|--------------------------|
| `guardrail.safety`  | `gliguard-LLMGuardrails-300M`-class          | six moderation tasks     |
| `guardrail.pii`     | `gliner2-privacy-filter-PII-multi`-class     | PII entity spans (en)    |
| `guardrail.injection` | `llama-prompt-guard-2-86m`-class (optional) | `jailbreak_detection`    |

Neither slug appears here: they are seeded SYSTEM rows a platform admin owns.

`guardrail.injection` (TASK-1049 R1) is OPTIONAL: when a row resolves, the
`jailbreak_detection` task is asked of THAT model (its own task spec, benign labels,
threshold and serving library) and never of the `guardrail.safety` model; when no row
resolves, nothing changes. A route that resolved but cannot answer (tenant veto, an
unreadable row, no task spec) makes the task UNDETERMINED — it never folds back to
`guardrail.safety`, which would serve a tenant the model it vetoed.

Fail posture — FAIL-CLOSED and never fabricating. Every delegation failure
raises `GuardrailUndeterminedError`, which the routes map to 503 (single-item)
or a per-element `undetermined` (batch). `safe: true` on this service's wire
still always means a model actually computed it.
"""

from __future__ import annotations

import asyncio
from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Any

from guardrail.core.errors import REASON_ENGINE_ERROR, GuardrailUndeterminedError
from guardrail.core.logging import get_logger
from guardrail.services.external_nlp_client import ClassifiedTasks, NlpGuardClient

logger = get_logger(__name__)

#: Which moderation task names each `guardrail_type` consults. The task NAMES
#: are part of the model contract (they are the schema keys the safety model was
#: trained on); the LABELS behind each name are configuration and come from the
#: registry row. Prompt-side tasks are used because guardrail screens INPUT text;
#: `response_*` tasks are available in the same taxonomy for callers that submit
#: a prompt+response pair, and are run only when the registry declares them.
PROMPT_SAFETY_TASKS = ("prompt_safety", "prompt_toxicity")
ADVERSARIAL_TASKS = ("jailbreak_detection",)
RESPONSE_TASKS = ("response_safety", "response_toxicity", "response_refusal")
#: The tasks the optional `guardrail.injection` model answers (TASK-1049 R1). Only
#: these: a taxonomy on that row that declares more does not move them off GLiGuard.
INJECTION_TASKS = ADVERSARIAL_TASKS

#: Labels that mean "nothing detected" in a multi-label result — they are not
#: issues. Sourced from the taxonomy itself, not assumed: the registry row's
#: `benignLabels` names them, and this is the bootstrap set when it does not.
_DEFAULT_BENIGN = frozenset({"benign", "none", "safe", "compliance"})


@dataclass(frozen=True)
class SafetyPolicy:
    """The resolved policy for one request — every field registry-sourced."""

    #: task name → gliner2 task spec (`labels`, `multi_label`, `cls_threshold`).
    tasks: dict[str, dict[str, Any]] = field(default_factory=dict)
    #: PII label taxonomy for the PII model.
    pii_labels: list[str] = field(default_factory=list)
    #: Threshold the PII model flags at.
    pii_threshold: float = 0.5
    #: Threshold the moderation model flags at.
    classification_threshold: float = 0.4
    #: Labels that mean "clean" and must not be reported as issues.
    benign_labels: frozenset[str] = _DEFAULT_BENIGN
    #: `injectionFlagScoreFloor` off the `guardrail.safety` row (TASK-1150). ``None`` ⇒ no floor.
    injection_flag_score_floor: float | None = None
    #: Check name → its flag floor, off the `guardrail.safety` row (TASK-1150). Empty ⇒ none.
    task_flag_score_floors: dict[str, float] = field(default_factory=dict)
    #: `piiStructuredRules` off the `guardrail.pii` row, as stored. ``None`` ⇒ no opinion.
    pii_structured_rules: Any = None

    def tasks_for(self, guardrail_type: str) -> dict[str, dict[str, Any]]:
        """The subset of the declared task schema a `guardrail_type` runs."""
        wanted = _wanted_task_names(guardrail_type)
        # Intersect with what the registry actually DECLARED: a taxonomy that
        # omits a task simply does not run it — guardrail never invents one.
        return {name: spec for name, spec in self.tasks.items() if name in wanted}


def _wanted_task_names(guardrail_type: str) -> set[str]:
    """Which moderation task NAMES a legacy `guardrail_type` consults."""
    if guardrail_type == "prompt_injection":
        return set(ADVERSARIAL_TASKS)
    if guardrail_type == "content_safety":
        return set(PROMPT_SAFETY_TASKS)
    if guardrail_type == "pii_detection":
        return set()
    return set(PROMPT_SAFETY_TASKS) | set(ADVERSARIAL_TASKS) | set(RESPONSE_TASKS)


@dataclass(frozen=True)
class InjectionRoute:
    """`jailbreak_detection` on the `guardrail.injection` model (TASK-1049 R1).

    Every field is the injection ROW's own declaration — its task spec, its benign
    labels, its client (which carries its model id, threshold and `libraryName`). Exists
    only when a row RESOLVED; "no row" is no route at all (the task stays on
    `guardrail.safety`). ``unavailable`` names why a resolved route cannot answer
    (`vetoed` / `unreadable` / `no_task_spec`) — the task is then undetermined.
    """

    tasks: dict[str, dict[str, Any]] = field(default_factory=dict)
    benign_labels: frozenset[str] = _DEFAULT_BENIGN
    client: NlpGuardClient | None = None
    unavailable: str = ""
    #: `injectionFlagScoreFloor` off the `guardrail.injection` row (TASK-1150).
    flag_score_floor: float | None = None


class SafetyAnalyzer:
    """Runs the policy against `apps/nlp`. Same async surface the provider had."""

    def __init__(
        self,
        policy: SafetyPolicy,
        *,
        safety_client: NlpGuardClient | None = None,
        pii_client: NlpGuardClient | None = None,
        injection: InjectionRoute | None = None,
    ) -> None:
        self.policy = policy
        self._safety_client = safety_client
        self._pii_client = pii_client
        self._injection = injection

    # ── task routing (TASK-1049 R1) ──────────────────────────────────────

    def _routed(self, task: str) -> bool:
        """True when ``task`` is answered by the `guardrail.injection` route."""
        return self._injection is not None and task in INJECTION_TASKS

    def route_groups(self, task_names: Sequence[str]) -> list[tuple[str, ...]]:
        """Split ``task_names`` by the model that answers them, in caller order.

        One group (today's single call) when no injection route resolved; otherwise the
        `guardrail.safety` tasks and the injection tasks, so each is one classify call
        with its own window-cache entries and its own outage.
        """
        safety = tuple(name for name in task_names if not self._routed(name))
        injection = tuple(name for name in task_names if self._routed(name))
        return [group for group in (safety, injection) if group]

    def declared_tasks(self, task_names: Sequence[str]) -> tuple[str, ...]:
        """The subset of ``task_names`` a classify call actually SENDS, in caller order.

        A task is sent only when the model that answers it declares a spec for it
        (`_ask_safety` / `_ask_injection`); an undeclared task is simply absent from the
        answer, which is not an omission. TASK-1050 follow-up I: the window cache stores a
        classify answer only when it names every declared task.
        """
        injection = self._injection.tasks if self._injection is not None else {}
        return tuple(
            name
            for name in task_names
            if (name in injection if self._routed(name) else name in self.policy.tasks)
        )

    def benign_labels_for(self, task: str) -> frozenset[str]:
        """The labels that mean "clean" for ``task`` — read off the model that answers it."""
        if self._routed(task) and self._injection is not None:
            return self._injection.benign_labels
        return self.policy.benign_labels

    def flag_score_floor_for(self, task: str) -> float | None:
        """``task``'s flag floor, off the model that answers it. ``None`` ⇒ none."""
        if task not in INJECTION_TASKS:
            return self.policy.task_flag_score_floors.get(task)
        if self._routed(task) and self._injection is not None:
            return self._injection.flag_score_floor
        return self.policy.injection_flag_score_floor

    def _apply_flag_floors(self, answer: ClassifiedTasks) -> ClassifiedTasks:
        """Remove each non-benign label scoring below its check's floor (TASK-1150).

        This is the one place the floor is decided: every path to a verdict (screening, the
        realtime plane, `analyze_content`) reads labels through this analyzer, and `apps/nlp`
        keeps returning raw labels it does not interpret. A label with no score is never removed:
        no confidence is not a low confidence.
        """
        labels = dict(answer.labels)
        below_floor: dict[str, dict[str, float]] = {}
        for task, value in answer.labels.items():
            floor = self.flag_score_floor_for(task)
            if floor is None or value is None:
                continue
            scores = answer.scores.get(task) or {}
            benign = self.benign_labels_for(task)
            kept: list[str] = []
            removed: dict[str, float] = {}
            for label in [value] if isinstance(value, str) else [str(v) for v in value]:
                score = scores.get(label)
                if score is not None and score < floor and label.lower() not in benign:
                    removed[label] = score
                else:
                    kept.append(label)
            if removed:
                labels[task] = kept
                below_floor[task] = removed
                logger.info(
                    "guardrail.classifier.below_flag_floor",
                    task=task,
                    labels=removed,
                    floor=floor,
                    model=self.model_for(task),
                )
        if not below_floor:
            return answer
        return ClassifiedTasks(labels=labels, scores=answer.scores, below_floor=below_floor)

    async def _ask_safety(
        self, task_names: Sequence[str], text: str, *, scored: bool
    ) -> ClassifiedTasks:
        wanted = {name: spec for name, spec in self.policy.tasks.items() if name in task_names}
        if not wanted:
            return ClassifiedTasks(labels={}, scores={})
        if self._safety_client is None:
            raise GuardrailUndeterminedError(
                REASON_ENGINE_ERROR,
                "no safety model is selected (guardrail.safety) — refusing to report 'safe'",
            )
        if scored:
            return await self._safety_client.classify_scored(wanted, text)
        return ClassifiedTasks(labels=await self._safety_client.classify(wanted, text), scores={})

    async def _ask_injection(
        self, task_names: Sequence[str], text: str, *, scored: bool
    ) -> ClassifiedTasks:
        route = self._injection
        if route is None or route.unavailable or route.client is None:
            reason = route.unavailable if route is not None else "absent"
            raise GuardrailUndeterminedError(
                REASON_ENGINE_ERROR,
                f"the guardrail.injection selection is unavailable ({reason}) — "
                "jailbreak_detection does not fall back to guardrail.safety",
            )
        wanted = {name: spec for name, spec in route.tasks.items() if name in task_names}
        if not wanted:
            return ClassifiedTasks(labels={}, scores={})
        if scored:
            return await route.client.classify_scored(wanted, text)
        return ClassifiedTasks(labels=await route.client.classify(wanted, text), scores={})

    async def _ask(self, task_names: Sequence[str], text: str, *, scored: bool) -> ClassifiedTasks:
        """One call per model the tasks route to (concurrently); results merged.

        Fail-CLOSED as a whole for a MIXED call: either half failing raises. The
        screener asks per `route_groups` group, so there an outage of one model leaves
        the other model's checks decided.
        """
        groups = self.route_groups(task_names)
        if not groups:
            return ClassifiedTasks(labels={}, scores={})
        # A floor is decided on the score, so a floored task is always asked for one.
        scored = scored or any(self.flag_score_floor_for(name) is not None for name in task_names)
        answers = await asyncio.gather(
            *(
                (self._ask_injection if self._routed(group[0]) else self._ask_safety)(
                    group, text, scored=scored
                )
                for group in groups
            )
        )
        if len(answers) == 1:
            return self._apply_flag_floors(answers[0])
        labels: dict[str, Any] = {}
        scores: dict[str, dict[str, float]] = {}
        for answer in answers:
            labels.update(answer.labels)
            scores.update(answer.scores)
        return self._apply_flag_floors(ClassifiedTasks(labels=labels, scores=scores))

    # ── the seam `services/screening.py` composes over ───────────────────

    async def classify_tasks(self, task_names: Sequence[str], text: str) -> dict[str, Any]:
        """Run exactly the named moderation tasks, from the resolved taxonomy.

        `analyze_content` collapses labels into guardrail's legacy
        `safe`/`issues` shape; the bidirectional screener needs the labels
        THEMSELVES, per task, to build an attributable per-check record. Both read
        the same registry-sourced task schema — a task the taxonomy does not
        declare is simply absent from the result, never invented.
        """
        results: dict[str, Any] = (await self._ask(task_names, text, scored=False)).labels
        return results

    async def classify_tasks_scored(self, task_names: Sequence[str], text: str) -> ClassifiedTasks:
        """`classify_tasks`, with the per-label confidences kept.

        The realtime plane's session aggregate needs a GRADED per-window score;
        `analyze_content` and `services/screening.py` need only the labels and are
        deliberately left on the label-only seam. One peer call either way — the
        confidences ride with the labels rather than costing a second pass.
        """
        return await self._ask(task_names, text, scored=True)

    def usage_detail(self) -> dict[str, Any] | None:
        """The delegated executors' own per-call usage, when one reported it.

        Guardrail hosts no weights, so any spend a check incurs is the PEER's, and
        this is the seam `services/screening.py` reads to ride it back to the
        billing plane on the verdict (TASK-878/G2). `apps/nlp` runs local weights
        and reports no usage today, so this is normally `None` — deliberately
        `None` rather than a zeroed block, because a zero row says the call was
        free rather than that it never happened.
        """
        injection_client = self._injection.client if self._injection is not None else None
        for client in (self._safety_client, injection_client, self._pii_client):
            usage = getattr(client, "last_usage_detail", None)
            if isinstance(usage, dict) and usage:
                return usage
        return None

    def model_for(self, check: str) -> str:
        """Which model answers a given check — part of every attributable verdict."""
        if self._routed(check) and self._injection is not None:
            client = self._injection.client
        else:
            client = self._pii_client if check == "pii_leak" else self._safety_client
        return str(getattr(client, "model_id", "") or "")

    # ── PII spans (the `/guardrail/redact` path) ─────────────────────────

    async def extract_pii_entities(self, text: str) -> list[Any]:
        """PII spans for redaction. Raises rather than reporting 'none found'."""
        if self._pii_client is None:
            raise GuardrailUndeterminedError(
                REASON_ENGINE_ERROR,
                "no PII model is selected (guardrail.pii) — cannot extract spans for redaction",
            )
        return list(await self._pii_client.extract_pii_entities(text))

    # ── moderation verdict (the `/guardrail/analyze` path) ───────────────

    async def analyze_content(
        self, text: str, guardrail_type: str = "comprehensive"
    ) -> dict[str, Any]:
        """Collapse the delegated per-task labels into guardrail's verdict shape."""
        issues: list[str] = []
        safe = True
        ran_something = False
        #: A REAL model score backing the verdict (PII span confidence), else None.
        score: float | None = None
        pii_labels: list[str] = []

        tasks: Any = self.policy.tasks_for(guardrail_type)
        if self._injection is not None:
            # TASK-1049 R1: the injection task is the injection row's, not GLiGuard's.
            wanted = _wanted_task_names(guardrail_type)
            tasks = [name for name in tasks if not self._routed(name)] + [
                name for name in INJECTION_TASKS if name in wanted
            ]
        if tasks:
            if self._safety_client is None and any(not self._routed(name) for name in tasks):
                raise GuardrailUndeterminedError(
                    REASON_ENGINE_ERROR,
                    "no safety model is selected (guardrail.safety) — refusing to report 'safe'",
                )
            results = (
                await self._safety_client.classify(tasks, text)  # type: ignore[union-attr]
                if self._injection is None
                and self.policy.injection_flag_score_floor is None
                and not self.policy.task_flag_score_floors
                else await self.classify_tasks(tasks, text)
            )
            ran_something = True
            for name in tasks:
                value = results.get(name)
                if value is None:
                    continue
                labels = [value] if isinstance(value, str) else [str(v) for v in value]
                benign = self.benign_labels_for(name)
                flagged = [label for label in labels if label.lower() not in benign]
                if flagged:
                    safe = False
                    issues.extend(f"{name}:{label}" for label in flagged)

        if guardrail_type in ("comprehensive", "pii_detection"):
            entities = await self.extract_pii_entities(text)
            ran_something = True
            if entities:
                safe = False
                # The public `issues` string stays `pii_detected`; WHICH labels fired rides in
                # the additive `pii_labels` (BUG-061). The spans are untouched, so
                # `/guardrail/redact` is unaffected.
                issues.append("pii_detected")
                pii_labels = list(dict.fromkeys(str(entity.label) for entity in entities))
                span_scores = [
                    float(entity.score)
                    for entity in entities
                    if getattr(entity, "has_score", True)
                    and isinstance(getattr(entity, "score", None), (int, float))
                ]
                if span_scores:
                    score = max(span_scores)

        if not ran_something:
            # A verdict nothing computed is not a pass.
            raise GuardrailUndeterminedError(
                REASON_ENGINE_ERROR,
                f"no task in the resolved taxonomy matches guardrail_type={guardrail_type!r}",
            )

        return {
            "safe": safe,
            "issues": issues,
            # The delegated surface returns labels, not calibrated per-label
            # scores, so guardrail reports a categorical confidence rather than
            # inventing a number: 1.0 when the taxonomy ran clean, 0.0 when it
            # flagged. The verdict, not the number, is what callers gate on.
            "confidence": 1.0 if safe else 0.0,
            # BUG-060/061: say what backs the verdict instead of letting the categorical
            # number above read as a probability ("safe, 100%" / "Unsafe, 0%"). `score` is a
            # real model confidence or None; consumers display it, never `confidence`.
            "confidence_kind": "score" if score is not None else "categorical",
            "score": score,
            "pii_labels": pii_labels,
        }

    async def batch_analyze(
        self,
        texts: list[str],
        guardrail_type: str = "comprehensive",
        gate: Any = None,
    ) -> list[Any]:
        """Analyze many texts concurrently; per-element failures stay per-element.

        BOUNDED when a gate is supplied : the list is caller-supplied,
        so a bare `gather` lets one request fan out arbitrarily wide against the
        peers — the classic way a single client takes a shared safety plane down.
        """
        if gate is not None:
            bounded: list[Any] = await gate.map(
                lambda text: self.analyze_content(text, guardrail_type),
                texts,
                return_exceptions=True,
            )
            return bounded
        return list(
            await asyncio.gather(
                *(self.analyze_content(text, guardrail_type) for text in texts),
                return_exceptions=True,
            )
        )
