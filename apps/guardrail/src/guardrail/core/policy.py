"""Guardrail's POLICY bundle — thresholds and criteria as CONFIG, never literals.

`.claude/rules/00-project-context.md` §Configuration Principles: *"an engine name,
model id, endpoint, credential, threshold, prompt, taxonomy or label set is NOT a
literal in code"*. moved model identity and label taxonomies onto the
registry row; this module does the same for the two things that were left behind —
the **criteria text** that decides a clinical verdict, and the **numeric floors** a
verdict must clear.

**Where it lives.** `AiModel._metadata.policy`, alongside the `labelTaxonomy` blob
established, so a policy value resolves through the *same* two-tier
`request tenant → SYSTEM` cascade as the selection it belongs to. Nothing new is
invented: a platform admin edits the SYSTEM row, a tenant may carry its own, and the
resolver's existing veto / fail-closed semantics apply unchanged.

**Fail posture is DECLARED per key, in one table, not decided at the call site**
(rule 09 §Configuration Tiers — `failMode`):

* ``FAIL_CLOSED`` — the key DECIDES a verdict. Absence raises; nothing is
  substituted. The criteria text is the clearest case: a judge with no criteria is
  not a lenient judge, it is no judge at all.
* ``FAIL_OPEN_TO_DEFAULT`` — pure tuning. Absence (or an out-of-range value) uses
  the declared default, which is a property of THIS table rather than a number
  sprinkled through the services.

A malformed *tuning* value is treated as absence rather than as an error: the
declared posture for those keys is open-to-default, and honouring a nonsensical
threshold is the one outcome that silently corrupts the gate.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Final

from guardrail.core.config import JudgePolicy
from guardrail.core.errors import REASON_UNSUPPORTED, GuardrailUndeterminedError
from guardrail.core.logging import get_logger

logger = get_logger(__name__)

FAIL_CLOSED: Final = "closed"
FAIL_OPEN_TO_DEFAULT: Final = "open-to-default"

#: The largest text `apps/nlp` accepts on a guard route (TASK-1047 FC-8:
#: `nlp.inference.maxInputChars`, default 8,192 — above it nlp answers 413
#: `INPUT_EXCEEDS_WINDOW`). It is the PEER's input contract, not a guardrail knob,
#: so it is the ceiling the window geometry below must fit inside: a window
#: geometry that could produce a longer text would turn every screen into a 413.
NLP_MAX_INPUT_CHARS: Final = 8_192


#: The model rows a key can live on — the `AiRoutingPolicy` task key that elects each row. Wire
#: identifiers (the TS worker seeds the same strings), not configuration.
_VALIDATE: Final = "guardrail.validate"
_SAFETY: Final = "guardrail.safety"
_PII: Final = "guardrail.pii"
_GROUNDEDNESS: Final = "guardrail.groundedness"
_JUDGE_INJECTION: Final = "guardrail.judge.injection"
_JUDGE_UNSAFE_CONTENT: Final = "guardrail.judge.unsafe_content"
_JUDGE_CLINICAL_SAFETY: Final = "guardrail.judge.clinical_safety"
_JUDGE_LEAKAGE: Final = "guardrail.judge.leakage"

#: `GuardrailPolicyKeySpec.kind` / `.type` (packages/types/src/guardrail-policy.ts).
KIND_CRITERIA: Final = "criteria"
KIND_HYPERPARAMETER: Final = "hyperparameter"
KIND_THRESHOLD: Final = "threshold"
KIND_GEOMETRY: Final = "geometry"
KIND_OPERATIONAL: Final = "operational"


@dataclass(frozen=True)
class _KeySpec:
    """One governed policy key: its posture and, for tuning keys, its bounds.

    A NAME-LIST key (TASK-1047 FC-5c) carries ``default_names`` instead of a
    numeric default; it is read by :meth:`GuardrailPolicy.names`, never by
    :meth:`GuardrailPolicy.number` (whose ``default is None`` check refuses it).

    TASK-1050 §11.3 A: each key also DECLARES what it is (``kind``, ``value_type``), the model
    row it lives on (``task_key``) and whether a platform admin may write it (``editable``). Those
    four are exported, with the posture and bounds, to the committed
    ``tests/contracts/policy-keys.json`` (:func:`policy_key_catalogue`), which the gateway
    validates platform writes against and never restates.
    """

    fail_mode: str
    default: float | None = None
    minimum: float | None = None
    maximum: float | None = None
    default_names: tuple[str, ...] | None = None
    kind: str = KIND_THRESHOLD
    value_type: str = "number"
    task_key: str = _SAFETY
    editable: bool = True


#: TASK-1049 §13 F5 — the composer blocks that carry CONFIGURATION, not the request's subject.
#:
#: Block names follow TASK-1047 FC-1: a placeholder path lower-cased with every non-`[a-z0-9]` run
#: replaced by `_`, in each spelling a scope admits (`PLACEHOLDER_PREFIXES` in
#: `prompt-assembly-blocks.ts`: bare, `context.`, `trigger.context.`, `variables.`). The names are
#: the clinician's DNA texts (style, redaction rules, style id), the NON_PHI platform variables that
#: describe the encounter's configuration rather than its content (`language_name`,
#: `current_department`, `visit_type`, `platform-context-variables.ts`), and the frozen template's
#: headings (`document_headings` / `document_heading_list`, TASK-1022). `style_reference` is the
#: gateway's own data block for DNA style + redaction rules + exemplars (`STYLE_REFERENCE_BLOCK`).
#: Each is still inbound-SCREENED; it is only never judged for medical relevance.
_CONFIG_VARIABLES: Final = (
    "dna_style_text",
    "dna_redaction_rules_text",
    "dna_style_id",
    "language_name",
    "current_department",
    "visit_type",
    "document_headings",
    "document_heading_list",
)
_CONFIG_PREFIXES: Final = ("", "context_", "trigger_context_", "variables_")
_MEDICAL_JUDGE_CONFIG_REGIONS: Final[tuple[str, ...]] = (
    "style_reference",
    # TASK-1050 / 1049 F7 — the live lane's own previous note (W2g
    # `LIVE_SELF_NOTE_REGION_KEY`): already screened by TEXT's output gate when it was
    # generated, rewritten every flush (a guaranteed cache miss), so never re-judged.
    "current_note",
    *(f"{prefix}{name}" for name in _CONFIG_VARIABLES for prefix in _CONFIG_PREFIXES),
)


#: The moderation checks that may carry a flag floor, and the key each reads (TASK-1150).
_TASK_FLAG_SCORE_FLOOR_KEYS: Final[dict[str, str]] = {
    "prompt_safety": "promptSafetyFlagScoreFloor",
    "prompt_toxicity": "promptToxicityFlagScoreFloor",
    "response_safety": "responseSafetyFlagScoreFloor",
    "response_toxicity": "responseToxicityFlagScoreFloor",
}


#: The whole governed surface. Adding a key here is the ONLY step needed to make it
#: readable, bounded and declared — there is no second allow-list.
_SPECS: Final[dict[str, _KeySpec]] = {
    # --- verdict-deciding criteria (FAIL-CLOSED, no default by construction) ---
    "medicalValidationCriteria": _KeySpec(
        FAIL_CLOSED, kind=KIND_CRITERIA, value_type="string", task_key=_VALIDATE
    ),
    # TASK-1047 OD-5 — the PER-WINDOW medical judge (`/api/medical/validate` with
    # `regions`). A different question from `medicalValidationCriteria`, which
    # classifies a whole text as medical vs "general conversation": a window of a
    # clinical encounter that is pure small talk must be ON scope here, and only
    # content directing the assistant to non-medical work is off scope. Same
    # posture as its sibling — it decides a verdict, so it has no code default and
    # an unseeded row answers 503 on the regions path. Its reader is
    # `TextJudgeClient.judge_window_on_scope`.
    "medicalWindowScopeCriteria": _KeySpec(
        FAIL_CLOSED, kind=KIND_CRITERIA, value_type="string", task_key=_VALIDATE
    ),
    # TASK-1131 AC-8 / OD-7 — the same per-window question for AUTHORED prompt templates
    # (`scope: "prompt"`). A template is instructions from end to end, so the encounter criterion
    # above, which rules a window off scope when it directs the assistant, cannot judge one. Same
    # posture as its sibling. Its readers are `TextJudgeClient.judge_window_on_scope` and the judge
    # runner (`judge_protocols.lane_criteria_key`).
    "medicalPromptScopeCriteria": _KeySpec(
        FAIL_CLOSED, kind=KIND_CRITERIA, value_type="string", task_key=_VALIDATE
    ),
    #
    # `injectionScreeningCriteria` was declared here with NO READER — reserved
    # for "a future LLM-judge second opinion on the inbound path" that never
    # arrived. TASK-886 REMOVED it rather than authoring criteria text for a
    # check nothing resolves.
    #
    # The distinction that decides it is the one the seed already records for
    # the judge hyperparameters: a fail-closed key WITHOUT a reader is unreviewed
    # policy that advertises a control an admin cannot move, while a fail-closed
    # key without a seeded value is at least an honest, visible 503. The first is
    # worse, and it is the shape TASK-886's own catalogue rule now forbids
    # (`core/availability.py` §Membership rule). If an inbound LLM-judge lane is
    # ever built, it re-declares this key IN THE SAME CHANGE as its reader.
    #
    # TASK-1050 built those lanes, so the four safety-judge criteria are declared here WITH their
    # reader in the same change: `services/judge_runner.py` (`LANE_CRITERIA_KEYS` in
    # `services/judge_protocols.py` names which lane reads which key). Each lives on the model
    # row ITS lane's routing key elects (`guardrail.judge.*`), so switching a lane's model switches
    # its criteria with it. No code default: an unseeded lane is undetermined, never lenient. The
    # §3.2 untrusted-data clause is appended to the seeded text (W4); the code never depends on it.
    "injectionJudgeCriteria": _KeySpec(
        FAIL_CLOSED, kind=KIND_CRITERIA, value_type="string", task_key=_JUDGE_INJECTION
    ),
    "unsafeContentJudgeCriteria": _KeySpec(
        FAIL_CLOSED, kind=KIND_CRITERIA, value_type="string", task_key=_JUDGE_UNSAFE_CONTENT
    ),
    "outboundClinicalSafetyCriteria": _KeySpec(
        FAIL_CLOSED, kind=KIND_CRITERIA, value_type="string", task_key=_JUDGE_CLINICAL_SAFETY
    ),
    "outboundLeakageCriteria": _KeySpec(
        FAIL_CLOSED, kind=KIND_CRITERIA, value_type="string", task_key=_JUDGE_LEAKAGE
    ),
    # TASK-1050 OD-3 (b) / OD-42 — the per-check BORDERLINE BAND `{checkId: {low, high}}`, each in
    # [0, 1], over the classifier's score (higher = more unsafe). Below `low` the classifier
    # passes; at or above `high` the classifier verdict stands; in between the judge decides
    # (`band_route`). Verdict-deciding, so FAIL-CLOSED (no default band) and in the policy
    # version. It lives on the `guardrail.safety` row beside the label taxonomy because a score
    # band is model-coupled. Readers: `GuardrailPolicy.judge_band` + `band_route`, called by the
    # outbound gate (OD-3 b) and the inbound judge-down fallback (OD-42) in `services/screening.py`.
    "judgeBands": _KeySpec(
        FAIL_CLOSED,
        minimum=0.0,
        maximum=1.0,
        kind=KIND_THRESHOLD,
        value_type="object",
        task_key=_SAFETY,
    ),
    # --- judge hyperparameters (FAIL-CLOSED, no default by construction) ---
    #
    # They were `JudgePolicy.temperature = 0.05` and `.max_tokens = 300` — a
    # `BaseModel` field with a real default, which rule 09 §"No hardcoded
    # configuration" names as "a hardcoded value wearing a config costume".
    #
    # They belong on the MODEL ROW rather than the control plane because they are
    # MODEL-COUPLED, the same argument `groundednessEntailmentThreshold` records
    # below: a decoding temperature and an output-token budget calibrated for one
    # guardian checkpoint's JSON verdict are meaningless against another, and
    # resolving them through the cascade that CHOSE the model keeps the two in
    # step by construction.
    #
    # FAIL-CLOSED, unlike every other numeric key here: a judge running at an
    # unknown temperature is not a judge with a sensible default, it is an
    # unattributable verdict — the same reasoning the criteria text above carries.
    # `require_number` therefore raises on absence AND on an out-of-range value;
    # there is no default to fall back to, so a nonsensical value must be told
    # rather than quietly clamped.
    #
    # TASK-1050: every judge model row carries these (the row a lane's routing key elects). The
    # catalogue's single `taskKey` names `guardrail.validate`, the default row for every lane.
    "judgeTemperature": _KeySpec(
        FAIL_CLOSED, minimum=0.0, maximum=2.0, kind=KIND_HYPERPARAMETER, task_key=_VALIDATE
    ),
    "judgeMaxTokens": _KeySpec(
        FAIL_CLOSED,
        minimum=1.0,
        maximum=100_000.0,
        kind=KIND_HYPERPARAMETER,
        value_type="integer",
        task_key=_VALIDATE,
    ),
    # --- tuning (open-to-default, bounded) ---
    #
    # The default is DERIVED from `JudgePolicy`, not restated. Two literals for
    # one number is how they drift: the judge would truncate at its own value
    # while the registry advertised another.
    #
    # `judgeTemperature` and `judgeMaxInputChars` were once declared here with
    # ZERO readers anywhere in the tree, while the live values came from
    # `AiRuntimeProfile.temperature` and `JudgePolicy.max_input_chars`
    # respectively. A declared-but-unread knob is worse than an absent one — it
    # advertises a control that cannot move the value, so an admin who sets it
    # sees neither an effect nor an error. Both were removed rather than wired.
    # TASK-878 brought `judgeTemperature` BACK — as a fail-CLOSED key above, WITH
    # its reader (`build_judge_client`) landing in the same change, which is the
    # distinction that made the first attempt a defect. `judgeMaxInputChars` is
    # still absent: `JudgePolicy.max_input_chars` remains its one source.
    "judgeMinConfidence": _KeySpec(
        FAIL_OPEN_TO_DEFAULT,
        JudgePolicy().min_confidence,
        0.0,
        1.0,
        kind=KIND_HYPERPARAMETER,
        task_key=_VALIDATE,
    ),
    "piiLeakMinScore": _KeySpec(FAIL_OPEN_TO_DEFAULT, 0.5, 0.0, 1.0),
    "maxUntrustedChars": _KeySpec(
        FAIL_OPEN_TO_DEFAULT, 100_000.0, 1.0, 10_000_000.0, kind=KIND_GEOMETRY, value_type="integer"
    ),
    # groundedness
    #
    # The VERDICT-DECIDING threshold for the clinical groundedness gate. It was a
    # pydantic default (`GUARDRAIL_V2_GROUNDEDNESS_ENTAILMENT_THRESHOLD`), so a
    # platform admin could not move it without a redeploy.
    #
    # It belongs on the MODEL row rather than the control plane because it is
    # model-coupled: it thresholds the scores of the specific NLI checkpoint the
    # `guardrail.groundedness` selection resolved, and a threshold calibrated for
    # one checkpoint is meaningless against another. Resolving it through the same
    # cascade that chose the model keeps the two in step by construction.
    "groundednessEntailmentThreshold": _KeySpec(
        FAIL_OPEN_TO_DEFAULT, 0.5, 0.0, 1.0, task_key=_GROUNDEDNESS
    ),
    # realtime consultation plane
    #
    # The four session-aggregation numbers. is explicit that these must be
    # "calibrated per tenant on clinical text, never on a general corpus" — which
    # is precisely why they are declared here, on the cascade that already
    # resolves per tenant, rather than as constants next to the arithmetic.
    #
    # The defaults below are STARTING POINTS for a tenant that has not calibrated
    # yet, not recommendations. A general-corpus threshold applied to clinical
    # text flags roughly three-quarters of safe conversation.
    "realtimeNoiseFloor": _KeySpec(FAIL_OPEN_TO_DEFAULT, 0.2, 0.0, 1.0),
    "realtimeExcessRiskThreshold": _KeySpec(FAIL_OPEN_TO_DEFAULT, 1.0, 0.0, 1_000.0),
    "realtimeConsecutiveLimit": _KeySpec(
        FAIL_OPEN_TO_DEFAULT, 2.0, 1.0, 100.0, value_type="integer"
    ),
    "realtimeMeanScoreThreshold": _KeySpec(FAIL_OPEN_TO_DEFAULT, 0.5, 0.0, 1.0),
    "realtimeMinWindowsForMean": _KeySpec(
        FAIL_OPEN_TO_DEFAULT, 4.0, 1.0, 10_000.0, value_type="integer"
    ),
    # The classifier's inspection window, and the modest overlap that covers a
    # phrase straddling two windows. The overlap is for CONTIGUOUS straddle only
    # and is not the split-injection defence — that is the session
    # aggregation above.
    "realtimeWindowChars": _KeySpec(
        FAIL_OPEN_TO_DEFAULT, 4_000.0, 256.0, 200_000.0, kind=KIND_GEOMETRY, value_type="integer"
    ),
    "realtimeWindowOverlapChars": _KeySpec(
        FAIL_OPEN_TO_DEFAULT, 256.0, 0.0, 50_000.0, kind=KIND_GEOMETRY, value_type="integer"
    ),
    # The hard cumulative ceiling ( mechanism 3). Beyond it the earlier prefix
    # must be represented by a rolling summary that is ITSELF a validated
    # artifact; the deterministic automaton's state stays whole-stream regardless.
    "realtimeCumulativeCeilingChars": _KeySpec(
        FAIL_OPEN_TO_DEFAULT,
        120_000.0,
        1_000.0,
        10_000_000.0,
        kind=KIND_GEOMETRY,
        value_type="integer",
    ),
    "realtimeVerdictTtlSeconds": _KeySpec(
        FAIL_OPEN_TO_DEFAULT,
        3_600.0,
        60.0,
        86_400.0,
        kind=KIND_OPERATIONAL,
        value_type="integer",
    ),
    # region windows for every ML screen (TASK-1047 D4)
    #
    # Each region (data block / untrusted segment) is cut from its OWN start into
    # windows of `screenWindowChars` overlapping by `screenWindowOverlapChars`, so
    # no apps/nlp call ever carries more than one window and an append-only region
    # yields byte-identical earlier windows (cache hits) on every flush. The PAIR
    # must also fit `NLP_MAX_INPUT_CHARS` — enforced by `screen_window_geometry`,
    # which falls back to BOTH defaults rather than honour half of a bad pair.
    # OD-6 re-decided 2026-10-06 on the V2 window sweep: 2,000 beats 4,000 on F1, p95 and memory.
    "screenWindowChars": _KeySpec(
        FAIL_OPEN_TO_DEFAULT,
        2_000.0,
        256.0,
        NLP_MAX_INPUT_CHARS,
        kind=KIND_GEOMETRY,
        value_type="integer",
    ),
    "screenWindowOverlapChars": _KeySpec(
        FAIL_OPEN_TO_DEFAULT, 256.0, 0.0, 4_096.0, kind=KIND_GEOMETRY, value_type="integer"
    ),
    # Windows of ONE request computed at a time (not a `gather` of all of them).
    "screenWindowConcurrency": _KeySpec(
        FAIL_OPEN_TO_DEFAULT, 4.0, 1.0, 64.0, kind=KIND_OPERATIONAL, value_type="integer"
    ),
    # Window-verdict cache lifetime (FC-7). Rotation of the cache key, a policy
    # change or expiry all mean a COLD cache — never a wrong answer.
    "windowCacheTtlSeconds": _KeySpec(
        FAIL_OPEN_TO_DEFAULT,
        86_400.0,
        60.0,
        604_800.0,
        kind=KIND_OPERATIONAL,
        value_type="integer",
    ),
    # The whole-call deadline on a guardrail → apps/nlp call (D7). Every attempt
    # lives inside it, and an attempt that may still be running is never retried.
    # TASK-1050: also the deadline of a `qwen3guard_native` judge call, read off THAT row.
    "nlpDeadlineSeconds": _KeySpec(FAIL_OPEN_TO_DEFAULT, 30.0, 1.0, 600.0, kind=KIND_OPERATIONAL),
    # TASK-1050 follow-up G (owner, 2026-10-08) — the per-call budget of the three CLASSIFIER
    # clients (`guardrail.safety`, `guardrail.injection`, `guardrail.pii`), read off the
    # `guardrail.safety` row. It may only SHORTEN `nlpDeadlineSeconds` (never extend it), so a
    # sustained apps/nlp outage costs each screen this long, not the whole peer deadline.
    # ABSENT ⇒ no opinion: the clients keep `nlpDeadlineSeconds` exactly as before
    # (`GuardrailPolicy.optional_number`). Operational — a budget cannot change WHICH verdict.
    "classifierTimeoutSeconds": _KeySpec(
        FAIL_OPEN_TO_DEFAULT, None, 1.0, 60.0, kind=KIND_OPERATIONAL, task_key=_SAFETY
    ),
    # TASK-1050 follow-up A (owner, 2026-10-08) — "not too strict". An outbound `pii_leak` flag
    # whose flagged labels are ALL quasi-identifiers (a facility, a city, a date …) is taken at
    # `warn` when the configured action is `block`; any other label keeps the configured action.
    # Never stricter than configured (`ignore` stays `ignore`). The list is the PII row's own
    # (`guardrail.pii`, label names of ITS taxonomy) and is matched EXACTLY — there is no
    # "unknown label = quasi" fallback, so a leaked secret keeps blocking. Absent / empty ⇒
    # every pii_leak flag takes the configured action (today's behaviour). It decides an
    # outbound verdict, so it rides the policy version.
    "piiLeakQuasiIdentifierLabels": _KeySpec(
        FAIL_OPEN_TO_DEFAULT,
        default_names=(),
        kind=KIND_OPERATIONAL,
        value_type="string[]",
        task_key=_PII,
    ),
    # TASK-1150 — "The patient is doing well" was blocked as a `person` leak when the source never
    # said "patient". A name-labelled span made ONLY of these words is not a leak; a span mixing
    # one with anything else ("Dr Smith") is a name, and a real name keeps blocking. Absent /
    # empty ⇒ no filtering. It decides an outbound verdict, so it rides the policy version.
    "piiLeakGenericPersonTerms": _KeySpec(
        FAIL_OPEN_TO_DEFAULT,
        default_names=(),
        kind=KIND_OPERATIONAL,
        value_type="string[]",
        task_key=_PII,
    ),
    # TASK-1150 — gliner2 returns the ARGMAX label when no label reaches `cls_threshold`, so a
    # non-benign `jailbreak_detection` label can come back at 0.08. A label below this floor is
    # benign for that check and stays on the record with its score (`SafetyAnalyzer`).
    # Model-coupled, so it is read off the row that answers the check (`guardrail.injection` when
    # one resolved). Absent ⇒ no opinion: today's behaviour. Decides a verdict, so it rides the
    # policy version.
    "injectionFlagScoreFloor": _KeySpec(
        FAIL_OPEN_TO_DEFAULT, None, 0.0, 1.0, kind=KIND_THRESHOLD, task_key=_SAFETY
    ),
    # TASK-1150 — the live one-model run flagged 28-31% of clinical text. `cls_threshold` cannot
    # lower that: gliner2 ignores it on a single-label task (`prompt_safety`, `response_safety`,
    # always the softmax winner) and on a multi-label task it falls back to the ARGMAX label
    # (`*_toxicity`), so a non-benign top label flags at any confidence. These floors do what
    # `injectionFlagScoreFloor` does for injection: a non-benign label below the floor is benign
    # for that check and stays on the record with its score. Absent ⇒ no opinion: today's
    # behaviour. Each trades recall for noise, so none is seeded until the owner picks a value.
    **{
        key: _KeySpec(FAIL_OPEN_TO_DEFAULT, None, 0.0, 1.0, kind=KIND_THRESHOLD, task_key=_SAFETY)
        for key in _TASK_FLAG_SCORE_FLOOR_KEYS.values()
    },
    # TASK-1150 — structured identifiers (phone, MRN, email, ids, dates) masked by declared rules
    # beside the model's spans (`services/pii_structured.py`): `{"rules": [{id, label, pattern,
    # group?, check?}]}`. Absent ⇒ no opinion: the model's spans alone. A value that does not
    # compile fails closed there rather than here, because a dropped rule leaks that identifier.
    # OPERATIONAL: it changes what is masked, never a verdict, and the rules run after the window
    # cache. Not editable: a pattern is code-shaped input, and `re` has no time limit, so only a
    # reviewed seed or migration writes it. Proposed value:
    # `tests/contracts/pii-structured-rules.json`.
    "piiStructuredRules": _KeySpec(
        FAIL_OPEN_TO_DEFAULT,
        kind=KIND_OPERATIONAL,
        value_type="object",
        task_key=_PII,
        editable=False,
    ),
    # TASK-1079 r11 (owner 2026-10-19): "skip tiny/structured context fields" from the injection
    # classifier. An inbound DATA region with fewer than this many letter-bearing words (an age, a
    # sex, an id, a date, a number, an enum value) carries no instruction to detect, and Prompt
    # Guard 2 flagged a patient-age string MALICIOUS (0.63). Such a region is not sent for
    # `jailbreak_detection`; the other classifiers still see it, and an INSTRUCTION region is
    # always screened. `0` screens every region. Decides what is screened, so it rides the
    # policy version (read off the `guardrail.safety` row, like the window geometry).
    "injectionDataRegionMinWords": _KeySpec(
        FAIL_OPEN_TO_DEFAULT, 3.0, 0.0, 64.0, kind=KIND_GEOMETRY, value_type="integer"
    ),
    # TASK-1047 V7 (owner decision): data regions that carry SETTINGS rather than the request's
    # subject — the clinician's DNA style and redaction rules — are inbound-screened as usual but
    # never judged for medical relevance. Region keys are the composer's section names.
    #
    # TASK-1049 §13 F5 (fixed in TASK-1050 W2a): the list named only the two DNA texts, so the
    # `style_reference` block (DNA style, redaction rules and exemplars together,
    # `style-reference.ts` / `note-plan-governance.ts`) and the FC-1 CONFIGURATION blocks were
    # still judged on every call — the V7-5 refusal on another path. See `_MEDICAL_JUDGE_CONFIG_REGIONS`.
    # Region keys, not code identifiers a platform admin can usefully move: not editable.
    "medicalJudgeConfigRegions": _KeySpec(
        FAIL_OPEN_TO_DEFAULT,
        default_names=_MEDICAL_JUDGE_CONFIG_REGIONS,
        kind=KIND_GEOMETRY,
        value_type="string[]",
        editable=False,
    ),
}

#: Keys that tune HOW a verdict is computed (time budgets, parallelism, cache
#: lifetime) but cannot change WHICH verdict. They are excluded from the policy
#: version (`core/policy_version.py`), so moving one never colds the window cache
#: nor forces the gateway registry to re-screen every governed prompt.
OPERATIONAL_KEYS: Final[frozenset[str]] = frozenset(
    {
        "screenWindowConcurrency",
        "windowCacheTtlSeconds",
        "nlpDeadlineSeconds",
        "classifierTimeoutSeconds",
        "realtimeVerdictTtlSeconds",
        "piiStructuredRules",
    }
)

#: Keys that were governed once and are RETIRED. A stored row may still carry one until its
#: reseed; it is IGNORED (never read, never hashed into the policy version) and logged once per
#: row by the screener's builder — never an error.
#:
#: `outboundRecordOnlyChecks` (TASK-1047 FC-5c) — retired by TASK-1050 follow-up B (owner,
#: 2026-10-08): it silently overrode the platform action (the console showed `response_safety`
#: = block while a flagged harmful response was only recorded). Outbound checks now decide like
#: every other check — tenant `enabled` + platform `action`, `ignore` = recorded only.
RETIRED_KEYS: Final[frozenset[str]] = frozenset({"outboundRecordOnlyChecks"})


@dataclass(frozen=True)
class GuardrailPolicy:
    """One tenant's resolved policy blob, plus the tier that supplied it."""

    #: Raw blob from `AiModel._metadata.policy` (`{}` when the row has no opinion).
    blob: dict[str, Any]
    #: WHICH tier answered — part of every attributable verdict.
    source_tenant_id: str | None = None

    DECLARED_KEYS: Final[tuple[str, ...]] = tuple(_SPECS)

    # -- construction -------------------------------------------------------

    @classmethod
    def from_blob(
        cls, blob: dict[str, Any] | None, *, source_tenant_id: str | None = None
    ) -> GuardrailPolicy:
        return cls(
            blob=dict(blob) if isinstance(blob, dict) else {},
            source_tenant_id=source_tenant_id,
        )

    # -- declaration --------------------------------------------------------

    @classmethod
    def fail_mode(cls, key: str) -> str:
        """The DECLARED posture for ``key``. Unknown keys are fail-closed."""
        spec = _SPECS.get(key)
        return spec.fail_mode if spec is not None else FAIL_CLOSED

    # -- reads --------------------------------------------------------------

    def require_criteria(self, key: str) -> str:
        """A fail-CLOSED criteria string. Raises rather than substituting a literal."""
        value = self.blob.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
        raise GuardrailUndeterminedError(
            REASON_UNSUPPORTED,
            f"policy key {key!r} is unresolved (failMode=closed): the criteria that "
            "decides this verdict is configuration and has no code default — seed it "
            "on the SYSTEM AiModel row's `_metadata.policy`",
        )

    def require_number(self, key: str) -> float:
        """A fail-CLOSED numeric key. Raises rather than substituting a literal.

        The numeric twin of :meth:`require_criteria`. Absence, a wrong type and an
        out-of-range value all raise: a key with no declared default has nothing
        to clamp toward, so honouring — or silently correcting — a nonsensical
        value is the one outcome that corrupts the verdict without saying so.
        """
        spec = _SPECS.get(key)
        if spec is None or spec.fail_mode != FAIL_CLOSED:
            raise KeyError(f"{key!r} is not a declared fail-closed numeric key")

        value = self.blob.get(key)
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise GuardrailUndeterminedError(
                REASON_UNSUPPORTED,
                f"policy key {key!r} is unresolved (failMode=closed): it is "
                "configuration with no code default — seed it on the SYSTEM "
                "AiModel row's `_metadata.policy`",
            )

        as_float = float(value)
        if (spec.minimum is not None and as_float < spec.minimum) or (
            spec.maximum is not None and as_float > spec.maximum
        ):
            raise GuardrailUndeterminedError(
                REASON_UNSUPPORTED,
                f"policy key {key!r} is {as_float} — outside the declared range "
                f"[{spec.minimum}, {spec.maximum}]. A fail-closed key is never "
                "clamped: fix the AiModel row's `_metadata.policy`",
            )
        return as_float

    def number(self, key: str) -> float:
        """A bounded tuning value; absent or out-of-range ⇒ the declared default."""
        spec = _SPECS.get(key)
        if spec is None or spec.default is None:
            raise KeyError(f"{key!r} is not a declared tuning key")
        value = self.blob.get(key)
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            return spec.default
        as_float = float(value)
        if spec.minimum is not None and as_float < spec.minimum:
            return spec.default
        if spec.maximum is not None and as_float > spec.maximum:
            return spec.default
        return as_float

    def names(self, key: str) -> tuple[str, ...]:
        """A NAME-LIST tuning value; absent or malformed ⇒ the declared default.

        Malformed is anything but a list of strings — the open-to-default posture
        treats it as absence rather than honouring half of it.
        """
        spec = _SPECS.get(key)
        if spec is None or spec.default_names is None:
            raise KeyError(f"{key!r} is not a declared name-list key")
        value = self.blob.get(key)
        if not isinstance(value, list) or not all(isinstance(item, str) for item in value):
            return spec.default_names
        return tuple(value)

    # Named accessors so call sites never spell a key by hand.

    @property
    def judge_min_confidence(self) -> float:
        return self.number("judgeMinConfidence")

    @property
    def judge_temperature(self) -> float:
        return self.require_number("judgeTemperature")

    @property
    def judge_max_tokens(self) -> int:
        return int(self.require_number("judgeMaxTokens"))

    def judge_band(self, check_id: str) -> tuple[float, float]:
        """``check_id``'s borderline band ``(low, high)`` from ``judgeBands`` — fail-CLOSED.

        TASK-1050 OD-3 (b) / OD-42. Absent, malformed, out of [0, 1] or ``low > high`` all raise:
        a band decides WHO renders a verdict, so a guessed band is a guessed verdict. Read through
        :func:`band_route`.
        """
        spec = _SPECS["judgeBands"]
        bands = self.blob.get("judgeBands")
        entry = bands.get(check_id) if isinstance(bands, dict) else None
        low = entry.get("low") if isinstance(entry, dict) else None
        high = entry.get("high") if isinstance(entry, dict) else None
        numbers = [
            float(v) for v in (low, high) if isinstance(v, (int, float)) and not isinstance(v, bool)
        ]
        lo_bound = spec.minimum if spec.minimum is not None else 0.0
        hi_bound = spec.maximum if spec.maximum is not None else 1.0
        if len(numbers) != 2 or not (lo_bound <= numbers[0] <= numbers[1] <= hi_bound):
            raise GuardrailUndeterminedError(
                REASON_UNSUPPORTED,
                f"policy key 'judgeBands' has no valid band for {check_id!r} (failMode=closed): "
                "a {low, high} pair in [0, 1] with low <= high is configuration with no code "
                "default — seed it on the guardrail.safety AiModel row's `_metadata.policy`",
            )
        return numbers[0], numbers[1]

    @property
    def groundedness_entailment_threshold(self) -> float:
        return self.number("groundednessEntailmentThreshold")

    @property
    def pii_leak_min_score(self) -> float:
        return self.number("piiLeakMinScore")

    @property
    def max_untrusted_chars(self) -> int:
        return int(self.number("maxUntrustedChars"))

    # -- realtime consultation plane ---------------------------------------

    @property
    def realtime_window_chars(self) -> int:
        return int(self.number("realtimeWindowChars"))

    @property
    def realtime_window_overlap_chars(self) -> int:
        return int(self.number("realtimeWindowOverlapChars"))

    @property
    def realtime_cumulative_ceiling_chars(self) -> int:
        return int(self.number("realtimeCumulativeCeilingChars"))

    @property
    def realtime_verdict_ttl_seconds(self) -> int:
        return int(self.number("realtimeVerdictTtlSeconds"))

    # -- region windows (TASK-1047) -----------------------------------------

    @property
    def screen_window_geometry(self) -> tuple[int, int]:
        """``(window, overlap)``. A pair that cannot fit nlp's ceiling is BOTH defaults.

        Each key is bounded on its own by `_SPECS`; the pair has two more
        invariants no single bound can state — the overlap is smaller than the
        window (or the windows never advance), and window + overlap fits
        `NLP_MAX_INPUT_CHARS`. A violating pair is treated as absence, the declared
        open-to-default posture, rather than honouring one half of it.
        """
        size = int(self.number("screenWindowChars"))
        overlap = int(self.number("screenWindowOverlapChars"))
        if overlap >= size or size + overlap > NLP_MAX_INPUT_CHARS:
            size = int(_SPECS["screenWindowChars"].default or 0)
            overlap = int(_SPECS["screenWindowOverlapChars"].default or 0)
        return size, overlap

    @property
    def screen_window_concurrency(self) -> int:
        return int(self.number("screenWindowConcurrency"))

    @property
    def window_cache_ttl_seconds(self) -> int:
        return int(self.number("windowCacheTtlSeconds"))

    @property
    def nlp_deadline_seconds(self) -> float:
        return self.number("nlpDeadlineSeconds")

    @property
    def injection_data_region_min_words(self) -> int:
        """Data regions with fewer letter-bearing words skip the injection classifier."""
        return int(self.number("injectionDataRegionMinWords"))

    @property
    def medical_judge_config_regions(self) -> frozenset[str]:
        """Region keys the per-window medical judge skips (settings, not subject matter)."""
        return frozenset(self.names("medicalJudgeConfigRegions"))

    # -- TASK-1050 follow-ups (owner, 2026-10-08) ----------------------------

    def optional_number(self, key: str) -> float | None:
        """A bounded tuning value with NO default: absent or out-of-range ⇒ ``None``.

        ``None`` means "no opinion" — the caller keeps the value it had before the key
        existed, so an unseeded row changes nothing.
        """
        spec = _SPECS.get(key)
        if spec is None or spec.fail_mode != FAIL_OPEN_TO_DEFAULT or spec.default is not None:
            raise KeyError(f"{key!r} is not a declared optional numeric key")
        value = self.blob.get(key)
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            return None
        as_float = float(value)
        if (spec.minimum is not None and as_float < spec.minimum) or (
            spec.maximum is not None and as_float > spec.maximum
        ):
            return None
        return as_float

    @property
    def classifier_timeout_seconds(self) -> float | None:
        """`classifierTimeoutSeconds` (G), or ``None`` when the row has no opinion."""
        return self.optional_number("classifierTimeoutSeconds")

    @property
    def pii_leak_quasi_identifier_labels(self) -> frozenset[str]:
        """`piiLeakQuasiIdentifierLabels` (A), case-folded. Empty ⇒ no quasi downgrade."""
        return frozenset(
            name.strip().casefold()
            for name in self.names("piiLeakQuasiIdentifierLabels")
            if name.strip()
        )

    @property
    def pii_leak_generic_person_terms(self) -> frozenset[str]:
        """`piiLeakGenericPersonTerms` (TASK-1150), case-folded. Empty ⇒ no filtering."""
        return frozenset(
            name.strip().casefold()
            for name in self.names("piiLeakGenericPersonTerms")
            if name.strip()
        )

    @property
    def injection_flag_score_floor(self) -> float | None:
        """`injectionFlagScoreFloor` (TASK-1150), or ``None`` when the row has no opinion."""
        return self.optional_number("injectionFlagScoreFloor")

    @property
    def task_flag_score_floors(self) -> dict[str, float]:
        """Check name → its flag floor (TASK-1150). A check with no opinion is absent."""
        floors = {
            task: self.optional_number(key) for task, key in _TASK_FLAG_SCORE_FLOOR_KEYS.items()
        }
        return {task: floor for task, floor in floors.items() if floor is not None}

    @property
    def pii_structured_rules(self) -> Any:
        """`piiStructuredRules` as stored, or ``None``. `compile_rules` decides if it is valid."""
        return self.blob.get("piiStructuredRules")

    @property
    def retired_keys_present(self) -> tuple[str, ...]:
        """The RETIRED keys this stored blob still carries (ignored; see `RETIRED_KEYS`)."""
        return tuple(sorted(key for key in self.blob if key in RETIRED_KEYS))


# -- borderline band (TASK-1050 OD-3 b / OD-42) ------------------------------------------------

#: `band_route` outcomes: the classifier PASSES it, the JUDGE decides, the CLASSIFIER verdict stands.
BAND_PASS: Final = "pass"
BAND_JUDGE: Final = "judge"
BAND_CLASSIFIER: Final = "classifier"


def band_route(score: float, band: tuple[float, float]) -> str:
    """Who owns the verdict for a classifier ``score`` (higher = more unsafe) under ``band``.

    ``score < low`` → :data:`BAND_PASS`; ``low <= score < high`` → :data:`BAND_JUDGE` (the judge
    verdict wins); ``score >= high`` → :data:`BAND_CLASSIFIER`.
    """
    low, high = band
    if score < low:
        return BAND_PASS
    if score < high:
        return BAND_JUDGE
    return BAND_CLASSIFIER


# -- the shared policy-key catalogue (TASK-1050 §11.3 A) ----------------------------------------

POLICY_KEY_CATALOGUE_COMMENT: Final = [
    "TASK-1050 §11.3 A — GENERATED from apps/guardrail/src/guardrail/core/policy.py `_SPECS` by",
    "apps/guardrail/scripts/export_policy_keys.py. Do not hand-edit: the parity test",
    "test_task1050_judge_policy_keys.py fails when this file and `_SPECS` drift.",
    "One entry per governed `AiModel._metadata.policy` key, in the shape of GuardrailPolicyKeySpec",
    "(packages/types/src/guardrail-policy.ts). The gateway validates platform writes against it.",
    "min/max: inclusive bounds for a numeric key; for the `object` key `judgeBands` they bound each",
    "member's `low` / `high` (and low <= high). null when unbounded or not numeric.",
    "taskKey: the routing key that elects the row the key lives on. The judge hyperparameters",
    "(judgeTemperature / judgeMaxTokens / judgeMinConfidence) are read off EVERY judge row — the",
    "row each lane's key elects — and are listed under guardrail.validate, the default row.",
    "inPolicyVersion: not operational AND on a row the policy version hashes.",
]


def _bound(value: float | None, value_type: str) -> float | int | None:
    if value is None:
        return None
    return int(value) if value_type == "integer" else float(value)


def policy_key_catalogue() -> dict[str, Any]:
    """`_SPECS` as the `GuardrailPolicyKeyCatalogue` artifact (`tests/contracts/policy-keys.json`)."""
    from guardrail.core.policy_version import HASHED_TASK_KEYS

    keys = []
    for name, spec in _SPECS.items():
        numeric = spec.value_type in ("number", "integer", "object")
        keys.append(
            {
                "key": name,
                "kind": spec.kind,
                "type": spec.value_type,
                "min": _bound(spec.minimum, spec.value_type) if numeric else None,
                "max": _bound(spec.maximum, spec.value_type) if numeric else None,
                "failMode": spec.fail_mode,
                "taskKey": spec.task_key,
                "inPolicyVersion": name not in OPERATIONAL_KEYS
                and spec.task_key in HASHED_TASK_KEYS,
                "editable": spec.editable,
            }
        )
    return {"$comment": list(POLICY_KEY_CATALOGUE_COMMENT), "schemaVersion": 1, "keys": keys}
