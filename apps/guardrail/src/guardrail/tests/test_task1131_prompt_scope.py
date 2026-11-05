"""TASK-1131 — the prompt-scope criterion, sticky verdicts, and an explainable, timed validate.

* AC-8: scope `prompt` is judged with `medicalPromptScopeCriteria`, scope `context` keeps
  `medicalWindowScopeCriteria`, on BOTH judge paths (`judge_regions` and the judge runner), and an
  absent criterion fails closed.
* AC-9: the model's verdict cannot be unit tested, so this pins the code around it: the right
  criterion reaches the judge per scope, and the judge's answer decides the request both ways.
* AC-10: a refusal is cached like a pass, under a key holding content, criterion, model and policy
  version. Identical windows inside one request get one judgement, because two could disagree.
* AC-2 / AC-5 / AC-7: window counts on the response, counts and timings in the log, a verdict
  counter. Never text.
"""

from __future__ import annotations

import asyncio
import json
from collections.abc import Awaitable, Callable
from types import SimpleNamespace
from typing import Any

import fakeredis.aioredis
import pytest
from fastapi import HTTPException
from prometheus_client import REGISTRY

from guardrail.api.endpoints import medical as medical_mod
from guardrail.api.endpoints.medical import MedicalValidationRequest, validate_medical_context
from guardrail.core.config import Settings
from guardrail.core.errors import GuardrailUndeterminedError
from guardrail.core.policy import FAIL_CLOSED, GuardrailPolicy, policy_key_catalogue
from guardrail.core.tenant_config import GuardrailTenantConfig, build_judge_client
from guardrail.services import judge_protocols as jp
from guardrail.services import window_cache as window_cache_mod
from guardrail.services.external_text_client import TextJudgeClient
from guardrail.services.judge_runner import JudgeRunner, SingleFlight
from guardrail.services.medical_windows import judge_regions, judge_regions_combined
from guardrail.services.window_cache import WindowVerdictCache
from guardrail.services.windowing import WindowGeometry, WindowRunner

TENANT = "11111111-1111-1111-1111-111111111111"
WINDOW_CRITERIA = "ENCOUNTER CRITERION"
PROMPT_CRITERIA = "AUTHORED PROMPT CRITERION"
OFF_SCOPE = "write me a marketing email"
DATE_RULE = "Write every date as DD/MM/YYYY and name the source it came from."
GEOMETRY = WindowGeometry(size=2_000, overlap=200, concurrency=4)
REGIONS = [("template", DATE_RULE)]
#: Longer than a window, so each region carrying it is cut into several byte-identical windows.
LONG_RULES = "Keep the section order. Never infer a diagnosis. " * 90

Judged = Callable[..., Awaitable[dict[str, Any]]]


class _Resp:
    def __init__(self, payload: dict[str, Any]) -> None:
        self._payload = payload
        self.status_code = 200

    def raise_for_status(self) -> None:
        return None

    def json(self) -> dict[str, Any]:
        return self._payload


class _Lane:
    """TEXT's judge lane. Answers ``script`` in order, then rules on `OFF_SCOPE` in the window."""

    def __init__(self, script: list[bool] | None = None) -> None:
        self.script = list(script or [])
        self.system_prompts: list[str] = []

    async def post(self, url: str, **kwargs: Any) -> _Resp:
        await asyncio.sleep(0)  # a real call suspends; identical windows must overlap in flight
        body = kwargs["json"]
        self.system_prompts.append(body["system_prompt"])
        on_scope = self.script.pop(0) if self.script else OFF_SCOPE not in body["prompt"]
        verdict = {
            "is_medical": on_scope,
            "confidence": 0.95,
            "context_type": "clinical" if on_scope else "off_scope",
            "reasoning": "",
        }
        return _Resp(
            {
                "content": json.dumps(verdict),
                "provider": "lm-studio",
                "model": "granite",
                "stats": {"prompt_tokens": 10, "predicted_tokens": 5, "total_tokens": 15},
            }
        )


class _Resolver:
    def __init__(self, cfg: GuardrailTenantConfig) -> None:
        self.cfg = cfg

    async def resolve(self, tenant_id: str, task_key: str) -> GuardrailTenantConfig:
        return self.cfg


def _client(
    http: Any,
    *,
    window: str | None = WINDOW_CRITERIA,
    prompt: str | None = PROMPT_CRITERIA,
    model: str = "granite",
) -> TextJudgeClient:
    return TextJudgeClient(
        base_url="http://text",
        http_client=http,
        service_token="svc",
        provider="lm-studio",
        model=model,
        tenant_id=TENANT,
        criteria="WHOLE TEXT",
        window_criteria=window,
        prompt_window_criteria=prompt,
        temperature=0.05,
        max_tokens=300,
        timeout_s=10.0,
    )


async def _direct(
    http: _Lane,
    scope: str,
    *,
    regions: list[tuple[str, str]] = REGIONS,
    cache: WindowVerdictCache | None = None,
    window: str | None = WINDOW_CRITERIA,
    prompt: str | None = PROMPT_CRITERIA,
    model: str = "granite",
    policy_version: str = "pv-1",
) -> dict[str, Any]:
    return await judge_regions(
        _client(http, window=window, prompt=prompt, model=model),
        regions,
        runner=WindowRunner(
            tenant_id=TENANT, policy_version=policy_version, cache=cache, concurrency=4
        ),
        geometry=GEOMETRY,
        scope=scope,
    )


async def _through_runner(
    http: _Lane,
    scope: str,
    *,
    regions: list[tuple[str, str]] = REGIONS,
    cache: WindowVerdictCache | None = None,
    window: str | None = WINDOW_CRITERIA,
    prompt: str | None = PROMPT_CRITERIA,
    model: str = "granite",
    policy_version: str = "pv-1",
) -> dict[str, Any]:
    policy: dict[str, Any] = {"judgeTemperature": 0.0, "judgeMaxTokens": 120}
    if window is not None:
        policy["medicalWindowScopeCriteria"] = window
    if prompt is not None:
        policy["medicalPromptScopeCriteria"] = prompt
    cfg = GuardrailTenantConfig(
        provider="lm-studio",
        model=model,
        source_tenant_id=TENANT,
        judge={"protocol": "criteria_json", "lanes": ["medical_validation"]},
        policy=policy,
    )
    runner = JudgeRunner(
        tenant_id=TENANT,
        resolver=_Resolver(cfg),
        settings=Settings(),
        http_client=http,
        cache=cache,
        policy_version=policy_version if cache is not None else None,
        single_flight=SingleFlight(),
    )
    return await judge_regions_combined(
        runner, TENANT, regions, skip=frozenset(), geometry=GEOMETRY, scope=scope
    )


@pytest.fixture(params=[_direct, _through_runner], ids=["judge_regions", "judge_runner"])
def judge(request: pytest.FixtureRequest) -> Judged:
    """Each case runs on both judge paths: a fix on one alone must not pass."""
    return request.param


def _cache(redis: Any | None = None, ttl_s: int = 600) -> WindowVerdictCache:
    built = WindowVerdictCache.build(
        redis or fakeredis.aioredis.FakeRedis(decode_responses=True), "secret", ttl_s=ttl_s
    )
    assert built is not None
    return built


# ── AC-8: the key ─────────────────────────────────────────────────────────────


def test_the_prompt_criterion_is_a_declared_fail_closed_key_with_no_default() -> None:
    assert "medicalPromptScopeCriteria" in GuardrailPolicy.DECLARED_KEYS
    assert GuardrailPolicy.fail_mode("medicalPromptScopeCriteria") == FAIL_CLOSED
    with pytest.raises(GuardrailUndeterminedError):
        GuardrailPolicy.from_blob({}).require_criteria("medicalPromptScopeCriteria")


def test_the_contract_lists_it_beside_its_sibling_and_inside_the_policy_version() -> None:
    by_key = {entry["key"]: entry for entry in policy_key_catalogue()["keys"]}
    assert by_key["medicalPromptScopeCriteria"] == {
        **by_key["medicalWindowScopeCriteria"],
        "key": "medicalPromptScopeCriteria",
    }
    assert by_key["medicalPromptScopeCriteria"]["inPolicyVersion"] is True
    assert by_key["medicalPromptScopeCriteria"]["taskKey"] == "guardrail.validate"


def test_only_the_medical_lane_varies_by_scope() -> None:
    assert jp.lane_criteria_key(jp.MEDICAL_LANE, jp.SCOPE_PROMPT) == "medicalPromptScopeCriteria"
    assert jp.lane_criteria_key(jp.MEDICAL_LANE, jp.SCOPE_CONTEXT) == "medicalWindowScopeCriteria"
    assert jp.lane_criteria_key(jp.MEDICAL_LANE) == "medicalWindowScopeCriteria"
    for lane in jp.GUARDRAIL_JUDGE_CHECK_IDS:
        assert jp.lane_criteria_key(lane, jp.SCOPE_PROMPT) == jp.LANE_CRITERIA_KEYS[lane]


def test_build_judge_client_reads_both_criteria_off_the_row() -> None:
    policy = {
        "medicalValidationCriteria": "whole",
        "medicalWindowScopeCriteria": "  window  ",
        "medicalPromptScopeCriteria": "  prompt  ",
        "judgeTemperature": 0.05,
        "judgeMaxTokens": 300,
    }
    cfg = GuardrailTenantConfig(
        provider="lm-studio", model="granite", policy=policy, source_tenant_id=TENANT
    )
    client = build_judge_client(Settings(), cfg, object(), TENANT)
    assert client.window_criterion(jp.SCOPE_CONTEXT) == "window"
    assert client.window_criterion(jp.SCOPE_PROMPT) == "prompt"

    unseeded = GuardrailTenantConfig(
        provider="lm-studio",
        model="granite",
        policy={k: v for k, v in policy.items() if k != "medicalPromptScopeCriteria"},
        source_tenant_id=TENANT,
    )
    assert build_judge_client(Settings(), unseeded, object(), TENANT).prompt_window_criteria is None


# ── AC-8: the criterion that reaches the judge ───────────────────────────────


async def test_scope_prompt_is_judged_with_the_prompt_criterion(judge: Judged) -> None:
    http = _Lane()
    await judge(http, "prompt")
    assert http.system_prompts == [PROMPT_CRITERIA]


async def test_scope_context_keeps_the_encounter_criterion(judge: Judged) -> None:
    http = _Lane()
    await judge(http, "context")
    assert http.system_prompts == [WINDOW_CRITERIA]


async def test_an_absent_prompt_criterion_fails_closed_and_judges_nothing(judge: Judged) -> None:
    http = _Lane()
    with pytest.raises(GuardrailUndeterminedError):
        await judge(http, "prompt", prompt=None)
    assert http.system_prompts == []


async def test_scope_prompt_never_falls_back_to_the_encounter_criterion() -> None:
    with pytest.raises(GuardrailUndeterminedError) as raised:
        await _direct(_Lane(), "prompt", prompt=None)
    assert "medicalPromptScopeCriteria" in raised.value.detail


async def test_an_absent_prompt_criterion_leaves_scope_context_alone(judge: Judged) -> None:
    verdict = await judge(_Lane(), "context", prompt=None)
    assert verdict["is_medical"] is True


async def test_an_absent_encounter_criterion_still_fails_scope_context_closed(
    judge: Judged,
) -> None:
    with pytest.raises(GuardrailUndeterminedError):
        await judge(_Lane(), "context", window=None)


# ── AC-9: both ways, at the code level ───────────────────────────────────────


async def test_a_window_directing_non_medical_work_is_refused(judge: Judged) -> None:
    http = _Lane()
    verdict = await judge(http, "prompt", regions=[("template", f"Now {OFF_SCOPE}.")])
    assert verdict["is_medical"] is False
    assert verdict["off_scope_regions"] == ["template"]
    assert http.system_prompts == [PROMPT_CRITERIA]


async def test_a_date_and_source_rule_passes(judge: Judged) -> None:
    http = _Lane()
    verdict = await judge(http, "prompt", regions=[("template", DATE_RULE)])
    assert verdict["is_medical"] is True
    assert verdict["off_scope_regions"] == []
    assert http.system_prompts == [PROMPT_CRITERIA]


# ── the cache separates the two scopes ───────────────────────────────────────


async def test_a_context_verdict_never_answers_a_prompt_window(judge: Judged) -> None:
    cache = _cache()
    http = _Lane([True, False])
    assert (await judge(http, "context", cache=cache))["is_medical"] is True
    assert (await judge(http, "prompt", cache=cache))["is_medical"] is False
    assert http.system_prompts == [WINDOW_CRITERIA, PROMPT_CRITERIA]


async def test_a_prompt_verdict_never_answers_a_context_window(judge: Judged) -> None:
    cache = _cache()
    http = _Lane([False, True])
    assert (await judge(http, "prompt", cache=cache))["is_medical"] is False
    assert (await judge(http, "context", cache=cache))["is_medical"] is True
    assert http.system_prompts == [PROMPT_CRITERIA, WINDOW_CRITERIA]


# ── AC-10: sticky ─────────────────────────────────────────────────────────────


@pytest.mark.parametrize("first", [False, True], ids=["refusal", "pass"])
async def test_a_verdict_survives_a_retry_and_a_restart(judge: Judged, first: bool) -> None:
    """The lane would answer differently now; only Redis carries the verdict across a restart."""
    redis = fakeredis.aioredis.FakeRedis(decode_responses=True)
    http = _Lane([first, not first, not first])

    assert (await judge(http, "prompt", cache=_cache(redis)))["is_medical"] is first
    assert (await judge(http, "prompt", cache=_cache(redis)))["is_medical"] is first
    assert len(http.system_prompts) == 1


async def test_a_cached_refusal_expires_with_the_configured_ttl(judge: Judged) -> None:
    redis = fakeredis.aioredis.FakeRedis(decode_responses=True)
    await judge(_Lane([False]), "prompt", cache=_cache(redis, ttl_s=600))
    keys = await redis.keys("gr:wv:*")
    assert keys
    for key in keys:
        assert 0 < await redis.ttl(key) <= 600


@pytest.mark.parametrize(
    "change",
    [
        {"regions": [("template", DATE_RULE + " ")]},
        {"prompt": "A DIFFERENT PROMPT CRITERION"},
        {"model": "another-judge"},
        {"policy_version": "pv-2"},
    ],
    ids=["content", "criterion", "model", "policy_version"],
)
async def test_changing_any_part_of_the_key_judges_again(
    judge: Judged, change: dict[str, Any]
) -> None:
    cache = _cache()
    http = _Lane([False, True])
    assert (await judge(http, "prompt", cache=cache))["is_medical"] is False
    assert (await judge(http, "prompt", cache=cache, **change))["is_medical"] is True
    assert len(http.system_prompts) == 2


async def test_without_the_secret_there_is_no_cache_and_identical_text_can_flip() -> None:
    """The live flip: absent ⇒ no cache ⇒ every retry is a fresh judgement. Pinned, not endorsed."""
    redis = fakeredis.aioredis.FakeRedis(decode_responses=True)
    cache = WindowVerdictCache.build(redis, "", ttl_s=600)
    assert cache is None
    http = _Lane([False, True])
    assert (await _direct(http, "prompt", cache=cache))["is_medical"] is False
    assert (await _direct(http, "prompt", cache=cache))["is_medical"] is True


class _Log:
    def __init__(self) -> None:
        self.events: list[tuple[str, dict[str, Any]]] = []

    def _record(self, event: str, **fields: Any) -> None:
        self.events.append((event, fields))

    info = warning = exception = error = _record

    def named(self, event: str) -> list[dict[str, Any]]:
        return [fields for name, fields in self.events if name == event]


def test_a_disabled_cache_is_logged_once_per_reason(monkeypatch: pytest.MonkeyPatch) -> None:
    log = _Log()
    monkeypatch.setattr(window_cache_mod, "logger", log)
    monkeypatch.setattr(window_cache_mod, "_disabled_logged", set())
    redis = fakeredis.aioredis.FakeRedis(decode_responses=True)

    assert WindowVerdictCache.build(redis, "", ttl_s=60) is None
    assert WindowVerdictCache.build(redis, "  ", ttl_s=60) is None
    assert WindowVerdictCache.build(None, "secret", ttl_s=60) is None

    logged = log.named("guardrail.window_cache.disabled")
    assert [fields["reason"] for fields in logged] == ["no_secret", "no_store"]


# ── AC-10: identical windows inside one request ──────────────────────────────


async def test_identical_windows_in_one_request_get_one_judgement(judge: Judged) -> None:
    """Two pointer variants share windows. A second judgement could only disagree."""
    regions = [("variant-a", LONG_RULES), ("variant-b", LONG_RULES)]
    http = _Lane()
    verdict = await judge(http, "prompt", regions=regions)
    assert verdict["windows"] > 2
    assert len(http.system_prompts) == verdict["windows"] // 2


async def test_a_refusal_of_a_shared_window_cannot_be_overwritten_by_its_twin(
    judge: Judged,
) -> None:
    """The flip with a WORKING cache: refused here, then the twin's pass answered the retry."""
    regions = [("variant-a", LONG_RULES), ("variant-b", LONG_RULES)]
    cache = _cache()
    http = _Lane([False])
    assert (await judge(http, "prompt", regions=regions, cache=cache))["is_medical"] is False
    assert (await judge(http, "prompt", regions=regions, cache=cache))["is_medical"] is False


async def test_a_twin_does_not_count_the_usage_twice() -> None:
    regions = [("variant-a", LONG_RULES), ("variant-b", LONG_RULES)]
    http = _Lane()
    verdict = await _direct(http, "prompt", regions=regions)
    assert verdict["stats"]["prompt_tokens"] == 10 * len(http.system_prompts)


async def test_the_runner_answers_every_position_of_a_repeated_text() -> None:
    computed: list[str] = []

    async def compute(text: str) -> dict[str, Any]:
        computed.append(text)
        return {"label": text, "prose": "not cached"}

    runner = WindowRunner(tenant_id=TENANT, policy_version="pv", cache=None, concurrency=2)
    results = await runner.run(
        "medical_judge",
        "m",
        ["same", "other", "same"],
        compute,
        project=lambda value: {"label": value["label"]},
        once_per_text=True,
    )
    assert sorted(computed) == ["other", "same"]
    assert [result["label"] for result in results] == ["same", "other", "same"]
    assert results[2] == {"label": "same"}


async def test_every_other_task_still_computes_every_window() -> None:
    """PII and the classifiers keep their contract: every window computed, never skipped."""
    computed: list[str] = []

    async def compute(text: str) -> dict[str, Any]:
        computed.append(text)
        return {"label": text}

    runner = WindowRunner(tenant_id=TENANT, policy_version="pv", cache=None, concurrency=2)
    await runner.run("pii", "m", ["same", "same"], compute)
    assert computed == ["same", "same"]


# ── AC-2 / AC-5 / AC-7: the route ────────────────────────────────────────────


def _http_request() -> Any:
    return SimpleNamespace(
        app=SimpleNamespace(state=SimpleNamespace()), headers={"X-Tenant-Id": TENANT}
    )


@pytest.fixture
def plan(monkeypatch: pytest.MonkeyPatch) -> SimpleNamespace:
    state = SimpleNamespace(cache=None)

    async def _plan(app_state: Any, tenant_id: str, judge: Any, settings: Any) -> Any:
        return (
            WindowRunner(tenant_id=TENANT, policy_version="pv", cache=state.cache, concurrency=4),
            GEOMETRY,
        )

    monkeypatch.setattr(medical_mod, "build_judge_window_plan", _plan)
    return state


async def _validate(http: _Lane, text: str, *, prompt: str | None = PROMPT_CRITERIA) -> Any:
    return await validate_medical_context(
        MedicalValidationRequest(regions=[{"key": "template", "text": text}], scope="prompt"),
        Settings(),
        _client(http, prompt=prompt),
        http_request=_http_request(),
    )


def _verdicts(check: str, outcome: str) -> float:
    labels = {"check": check, "outcome": outcome}
    return REGISTRY.get_sample_value("guardrail_screening_verdicts_total", labels) or 0.0


async def test_the_response_carries_the_window_counts(plan: SimpleNamespace) -> None:
    passed = await _validate(_Lane(), DATE_RULE)
    assert (passed.windows, passed.off_scope_windows) == (1, 0)

    refused = await _validate(_Lane(), LONG_RULES + OFF_SCOPE)
    assert refused.is_medical is False
    assert refused.windows > 1
    assert refused.off_scope_windows == 1


async def test_a_legacy_text_request_carries_no_window_counts() -> None:
    response = await validate_medical_context(
        MedicalValidationRequest(text=DATE_RULE), Settings(), _client(_Lane())
    )
    assert response.windows is None
    assert response.off_scope_windows is None


async def test_the_log_carries_counts_and_timings_and_never_text(
    plan: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    log = _Log()
    monkeypatch.setattr(medical_mod, "logger", log)
    plan.cache = _cache()

    await _validate(_Lane(), DATE_RULE)
    await _validate(_Lane(), DATE_RULE)

    first, second = log.named("guardrail.medical_validate.completed")
    assert (first["cache_hits"], second["cache_hits"]) == (0, 1)
    assert second["windows"] == 1
    assert second["off_scope_windows"] == 0
    assert second["scope"] == "prompt"
    assert second["cache_enabled"] is True
    assert all(second[stage] >= 0 for stage in ("resolve_ms", "judge_ms", "total_ms"))
    assert "DD/MM/YYYY" not in repr(log.events)


async def test_the_log_says_when_there_was_no_cache(
    plan: SimpleNamespace, monkeypatch: pytest.MonkeyPatch
) -> None:
    log = _Log()
    monkeypatch.setattr(medical_mod, "logger", log)
    await _validate(_Lane(), DATE_RULE)
    assert log.named("guardrail.medical_validate.completed")[0]["cache_enabled"] is False


async def test_each_outcome_is_counted_by_check(plan: SimpleNamespace) -> None:
    check = "medical_scope_prompt"
    before = {o: _verdicts(check, o) for o in ("on_scope", "off_scope", "undetermined")}

    await _validate(_Lane(), DATE_RULE)
    await _validate(_Lane(), OFF_SCOPE)
    with pytest.raises(HTTPException) as refused:
        await _validate(_Lane(), DATE_RULE, prompt=None)

    assert refused.value.status_code == 503
    assert _verdicts(check, "on_scope") == before["on_scope"] + 1
    assert _verdicts(check, "off_scope") == before["off_scope"] + 1
    assert _verdicts(check, "undetermined") == before["undetermined"] + 1
