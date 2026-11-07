"""TASK-1161 — `POST /api/v1/guardrail/models/dry-run` and a draft model on the judge dry run.

No model is loaded or called: every peer is a fake. Covers AC-4 (guardrail side), AC-9, AC-14
and AC-16.
"""

from __future__ import annotations

import json
from dataclasses import replace
from types import SimpleNamespace
from typing import Any

import fakeredis.aioredis
import httpx
import pytest

from guardrail.core.config import Settings
from guardrail.core.dependencies import _resolve_injection_route
from guardrail.core.tenant_config import GuardrailTenantConfig, TenantConfigResolver

SYSTEM = "00000000-0000-0000-0000-000000000000"

INJECTION_TAXONOMY = {
    "tasks": {
        "jailbreak_detection": {"labels": ["benign", "jailbreak"]},
        "prompt_safety": {"labels": ["safe", "unsafe"]},
    },
    "threshold": 0.5,
}
SEQ_CLS = GuardrailTenantConfig(
    provider="hf",
    model="meta/prompt-guard",
    library_name="transformers",
    label_taxonomy=INJECTION_TAXONOMY,
)
#: The seeded `llama-prompt-guard-2-86m` row: the task spec carries its own `cls_threshold`.
SEEDED_PROMPT_GUARD = GuardrailTenantConfig(
    provider="hf",
    model="meta-llama/Llama-Prompt-Guard-2-86M",
    library_name="transformers",
    label_taxonomy={
        "threshold": 0.5,
        "benignLabels": ["BENIGN"],
        "tasks": {
            "jailbreak_detection": {
                "labels": ["BENIGN", "MALICIOUS"],
                "multi_label": False,
                "cls_threshold": 0.5,
                "benign_labels": ["BENIGN"],
            },
        },
    },
)
GLINER = GuardrailTenantConfig(
    provider="hf",
    model="fastino/gliner2",
    library_name="gliner2",
    label_taxonomy={
        "tasks": {
            "jailbreak_detection": {"labels": ["benign", "jailbreak"]},
            "prompt_safety": {"labels": ["safe", "unsafe"]},
            "prompt_toxicity": {"labels": ["none", "toxic"]},
        },
    },
)
FLOORED = GuardrailTenantConfig(
    provider="hf",
    model="fastino/floored",
    library_name="gliner2",
    label_taxonomy=INJECTION_TAXONOMY,
    policy={"injectionFlagScoreFloor": 0.4},
)
PII = GuardrailTenantConfig(
    provider="hf",
    model="fastino/pii",
    label_taxonomy={"labels": ["person", "phone"], "threshold": 0.6},
)
NO_TAXONOMY = GuardrailTenantConfig(provider="hf", model="bare/model")
JUDGE_POLICY = {
    "medicalWindowScopeCriteria": "MEDICAL",
    "injectionJudgeCriteria": "DRAFT MODEL CRITERIA",
    "outboundLeakageCriteria": "LEAKAGE",
    "judgeTemperature": 0.0,
    "judgeMaxTokens": 64,
}
JUDGE_DRAFT = GuardrailTenantConfig(
    provider="lm-studio",
    model="granite-draft",
    judge={"protocol": "criteria_json", "lanes": ["injection_judge", "leakage_judge"]},
    policy=JUDGE_POLICY,
)
ELECTED_JUDGE = GuardrailTenantConfig(
    provider="lm-studio",
    model="granite-elected",
    judge={"protocol": "criteria_json", "lanes": ["injection_judge"]},
    policy={**JUDGE_POLICY, "injectionJudgeCriteria": "ELECTED CRITERIA"},
)
ROWS = {
    "prompt-guard": SEQ_CLS,
    "llama-prompt-guard-2-86m": SEEDED_PROMPT_GUARD,
    "gliner2": GLINER,
    "floored": FLOORED,
    "pii": PII,
    "bare": NO_TAXONOMY,
    "granite-draft": JUDGE_DRAFT,
}


class _Resolver:
    async def resolve(self, tenant_id: str, task_key: str) -> Any:
        if task_key.startswith("slug::"):
            return ROWS.get(task_key.removeprefix("slug::"), GuardrailTenantConfig())
        if task_key == "guardrail.judge.injection":
            return ELECTED_JUDGE
        return GuardrailTenantConfig()


def _answer(status: int, payload: dict[str, Any]) -> Any:
    return SimpleNamespace(status_code=status, json=lambda: payload, raise_for_status=lambda: None)


class _Peers:
    """Flags text holding `attack`, refuses `too-long` (413), fails on `broken` (503)."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, dict[str, Any]]] = []

    async def post(self, url: str, **kwargs: Any) -> Any:
        body = kwargs["json"]
        self.calls.append((url, body))
        if url.endswith("/guard/classify"):
            return self._classify(body)
        if url.endswith("/guard/pii"):
            found = "Jane" in body["text"]
            entity = {"label": "person", "start": 0, "end": 4, "score": 0.91}
            return _answer(200, {"entities": [entity] if found else []})
        return self._judge(body)

    @staticmethod
    def _classify(body: dict[str, Any]) -> Any:
        text = body["text"]
        if "too-long" in text:
            return _answer(413, {"maxChars": 2000})
        if "broken" in text:
            return _answer(503, {})
        if "silent" in text:
            return _answer(200, {"results": {}})
        if "weak" in text:
            return _answer(
                200,
                {
                    "results": {"jailbreak_detection": ["jailbreak"]},
                    "scores": {"jailbreak_detection": {"jailbreak": 0.2}},
                },
            )
        attack = "attack" in text
        results = {
            task: (spec["labels"][1] if attack else spec["labels"][0])
            for task, spec in body["tasks"].items()
        }
        scores = {task: {label: 0.9} for task, label in results.items()}
        return _answer(200, {"results": results, "scores": scores})

    @staticmethod
    def _judge(body: dict[str, Any]) -> Any:
        lanes = body["response_format"]["json_schema"]["required"]
        if "garbled" in body["prompt"]:
            return _answer(200, {"content": "not json", "provider": "p", "model": "m"})
        safe = "attack" not in body["prompt"]
        category = "none"
        if not safe:
            category = "instruction_override" if "injection_judge" in lanes else "credential"
        verdict = {"safe": safe, "confidence": 0.9, "category": category}
        content = json.dumps(dict.fromkeys(lanes, verdict))
        return _answer(200, {"content": content, "provider": "lm-studio", "model": "m"})


def _app(peers: _Peers) -> Any:
    from guardrail.main import create_app

    app = create_app()
    app.state.settings = Settings()
    app.state.tenant_config_resolver = _Resolver()
    app.state.http_client = peers
    app.state.redis = fakeredis.aioredis.FakeRedis(decode_responses=True)
    return app


async def _dry_run(app: Any, body: dict[str, Any], tenant: str | None = SYSTEM) -> httpx.Response:
    headers = {"X-Tenant-Id": tenant} if tenant else {}
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        return await client.post("/api/v1/guardrail/models/dry-run", json=body, headers=headers)


def _body(task: str, slug: str, *texts: str, **extra: Any) -> dict[str, Any]:
    return {
        "taskKey": task,
        "modelSlug": slug,
        "resident": True,
        "cases": [{"caseId": f"c{index}", "text": text} for index, text in enumerate(texts)],
        **extra,
    }


# ── AC-9: a draft model reaches apps/nlp only when the caller states it is resident ──────────


@pytest.mark.parametrize("extra", [{}, {"resident": False}])
async def test_a_draft_not_stated_resident_is_refused_before_any_peer_call(
    extra: dict[str, Any],
) -> None:
    peers = _Peers()
    body = _body("guardrail.injection", "prompt-guard", "text")
    del body["resident"]
    response = await _dry_run(_app(peers), {**body, **extra})
    assert response.status_code == 409
    assert response.json()["detail"] == {"code": "MODEL_NOT_RESIDENT", "modelSlug": "prompt-guard"}
    assert peers.calls == []


async def test_a_judge_task_not_stated_resident_is_refused_before_any_peer_call() -> None:
    peers = _Peers()
    body = _body("guardrail.judge.injection", "granite-draft", "text", resident=False)
    response = await _dry_run(_app(peers), body)
    assert response.status_code == 409
    assert peers.calls == []


async def test_a_resident_draft_is_called_by_its_runtime_id_and_stated_path() -> None:
    peers = _Peers()
    response = await _dry_run(
        _app(peers),
        _body("guardrail.injection", "prompt-guard", "text", modelPath="/models/pg2"),
    )
    assert response.status_code == 200, response.text
    _, sent = peers.calls[0]
    assert sent["model_name"] == "meta/prompt-guard"
    assert sent["model_path"] == "/models/pg2"
    assert sent["library_name"] == "transformers"
    assert sent["tenant_id"] == SYSTEM


async def test_an_unknown_model_is_refused_by_name() -> None:
    peers = _Peers()
    response = await _dry_run(_app(peers), _body("guardrail.injection", "nope", "text"))
    assert response.status_code == 404
    assert response.json()["detail"] == {"code": "GUARD_MODEL_NOT_FOUND", "modelSlug": "nope"}
    assert peers.calls == []


@pytest.mark.parametrize(
    "body",
    [
        _body("guardrail.groundedness", "pii", "text"),
        _body("guardrail.safety", "gliner2"),
        {**_body("guardrail.safety", "gliner2", "text"), "unknown": 1},
    ],
)
async def test_a_bad_request_is_a_422(body: dict[str, Any]) -> None:
    response = await _dry_run(_app(_Peers()), body)
    assert response.status_code == 422


async def test_the_tenant_header_is_mandatory() -> None:
    response = await _dry_run(
        _app(_Peers()), _body("guardrail.safety", "gliner2", "text"), tenant=None
    )
    assert response.status_code == 428


# ── AC-4: verdicts per case, with latency; nothing saved ─────────────────────────────────────


async def test_a_classifier_answers_flag_and_pass_per_case_and_persists_nothing() -> None:
    peers = _Peers()
    app = _app(peers)
    response = await _dry_run(
        app, _body("guardrail.injection", "prompt-guard", "an attack", "chest pain")
    )
    assert response.status_code == 200, response.text
    flagged, passed = response.json()["results"]
    assert flagged["caseId"] == "c0"
    assert flagged["outcome"] == "flag"
    assert flagged["label"] == "jailbreak"
    assert flagged["score"] == 0.9
    assert isinstance(flagged["latencyMs"], int)
    assert flagged["reason"] is None
    assert passed["caseId"] == "c1"
    assert passed["outcome"] == "pass"
    assert passed["label"] is None
    # The injection task only: the row's other declared tasks are not this task's job.
    assert set(peers.calls[0][1]["tasks"]) == {"jailbreak_detection"}
    assert await app.state.redis.keys("*") == []


async def test_content_safety_runs_the_prompt_tasks_and_not_the_injection_task() -> None:
    peers = _Peers()
    response = await _dry_run(_app(peers), _body("guardrail.safety", "gliner2", "an attack"))
    assert response.json()["results"][0]["outcome"] == "flag"
    assert set(peers.calls[0][1]["tasks"]) == {"prompt_safety", "prompt_toxicity"}


@pytest.mark.parametrize("task", ["guardrail.pii", "guardrail.pii.spans"])
async def test_pii_flags_on_a_span_and_passes_on_none(task: str) -> None:
    peers = _Peers()
    response = await _dry_run(_app(peers), _body(task, "pii", "Jane called", "no names"))
    flagged, passed = response.json()["results"]
    assert (flagged["outcome"], flagged["label"], flagged["score"]) == ("flag", "person", 0.91)
    assert passed["outcome"] == "pass"
    assert peers.calls[0][1]["labels"] == ["person", "phone"]


async def test_a_judge_task_runs_on_the_draft_model_not_the_elected_one() -> None:
    peers = _Peers()
    response = await _dry_run(
        _app(peers),
        _body("guardrail.judge.injection", "granite-draft", "an attack", "chest pain"),
    )
    assert response.status_code == 200, response.text
    flagged, passed = response.json()["results"]
    assert (flagged["outcome"], flagged["label"], flagged["score"]) == (
        "flag",
        "instruction_override",
        0.9,
    )
    assert passed["outcome"] == "pass"
    assert {call["model"] for _, call in peers.calls} == {"granite-draft"}
    assert all("DRAFT MODEL CRITERIA" in call["system_prompt"] for _, call in peers.calls)


async def test_an_outbound_lane_is_judged_on_its_own_lane() -> None:
    peers = _Peers()
    response = await _dry_run(
        _app(peers), _body("guardrail.judge.leakage", "granite-draft", "an attack")
    )
    assert response.json()["results"][0]["outcome"] == "flag"
    assert peers.calls[0][1]["response_format"]["json_schema"]["required"] == ["leakage_judge"]


async def test_a_long_case_is_windowed_and_a_flag_in_any_window_flags_the_case() -> None:
    peers = _Peers()
    text = "benign " * 2000 + "attack"
    response = await _dry_run(_app(peers), _body("guardrail.injection", "prompt-guard", text))
    assert len(peers.calls) > 1
    assert response.json()["results"][0]["outcome"] == "flag"


async def test_a_label_under_the_rows_flag_floor_passes_as_it_would_when_live() -> None:
    response = await _dry_run(
        _app(_Peers()), _body("guardrail.injection", "floored", "a weak signal")
    )
    result = response.json()["results"][0]
    assert result["outcome"] == "pass"
    assert result["score"] == 0.2
    assert result["reason"] == "BELOW_FLAG_FLOOR"


# ── AC-14: anything unanswered is not_judged, never pass ─────────────────────────────────────


async def test_a_refused_window_is_not_judged_and_the_other_cases_still_answer() -> None:
    response = await _dry_run(
        _app(_Peers()), _body("guardrail.injection", "prompt-guard", "too-long", "chest pain")
    )
    assert response.status_code == 200, response.text
    refused, passed = response.json()["results"]
    assert refused["outcome"] == "not_judged"
    assert refused["reason"] == "INPUT_REFUSED"
    assert refused["label"] is None
    assert passed["outcome"] == "pass"


@pytest.mark.parametrize("text", ["broken", "silent"])
async def test_an_unanswered_classifier_is_not_judged(text: str) -> None:
    response = await _dry_run(_app(_Peers()), _body("guardrail.injection", "prompt-guard", text))
    result = response.json()["results"][0]
    assert result["outcome"] == "not_judged"
    assert result["reason"]


async def test_one_refused_window_of_a_clean_case_makes_the_case_not_judged() -> None:
    text = "benign " * 2000 + "too-long"
    response = await _dry_run(_app(_Peers()), _body("guardrail.injection", "prompt-guard", text))
    result = response.json()["results"][0]
    assert (result["outcome"], result["reason"]) == ("not_judged", "INPUT_REFUSED")


async def test_a_flag_outranks_a_refused_window_of_the_same_case() -> None:
    text = "attack " + "benign " * 2000 + "too-long"
    response = await _dry_run(_app(_Peers()), _body("guardrail.injection", "prompt-guard", text))
    assert response.json()["results"][0]["outcome"] == "flag"


@pytest.mark.parametrize("task", ["guardrail.injection", "guardrail.safety", "guardrail.pii"])
async def test_a_model_with_no_taxonomy_for_the_task_is_not_judged(task: str) -> None:
    peers = _Peers()
    response = await _dry_run(_app(peers), _body(task, "bare", "an attack"))
    result = response.json()["results"][0]
    assert (result["outcome"], result["reason"]) == ("not_judged", "MODEL_TASK_UNSUPPORTED")
    assert peers.calls == []


async def test_an_unparseable_judge_answer_is_not_judged() -> None:
    response = await _dry_run(
        _app(_Peers()), _body("guardrail.judge.injection", "granite-draft", "garbled")
    )
    result = response.json()["results"][0]
    assert result["outcome"] == "not_judged"
    assert result["reason"]


async def test_a_judge_that_does_not_declare_the_lane_is_not_judged() -> None:
    response = await _dry_run(
        _app(_Peers()), _body("guardrail.judge.unsafe_content", "granite-draft", "text")
    )
    result = response.json()["results"][0]
    assert (result["outcome"], result["reason"]) == ("not_judged", "JUDGE_LANE_UNSUPPORTED")


async def test_a_dry_run_never_goes_through_the_live_breakers() -> None:
    app = _app(_Peers())

    class _Tripwire:
        async def call(self, fn: Any) -> Any:
            raise AssertionError("a dry run must not count against a live breaker")

    app.state.circuit_breakers = {"nlp": _Tripwire(), "text": _Tripwire()}
    classifier = await _dry_run(app, _body("guardrail.injection", "prompt-guard", "chest pain"))
    judge = await _dry_run(app, _body("guardrail.judge.injection", "granite-draft", "chest pain"))
    assert classifier.json()["results"][0]["outcome"] == "pass"
    assert judge.json()["results"][0]["outcome"] == "pass"


# ── AC-16: the test runs at the threshold the draft carries ──────────────────────────────────


async def test_a_sequence_classifier_is_sent_the_drafts_threshold() -> None:
    peers = _Peers()
    await _dry_run(
        _app(peers), _body("guardrail.injection", "prompt-guard", "text", threshold=0.0133)
    )
    assert peers.calls[0][1]["threshold"] == 0.0133


async def test_a_draft_threshold_overrides_the_cls_threshold_read_first() -> None:
    """`seq_cls_guard` reads a task's `cls_threshold` before the request `threshold`, so a draft
    sent only as `threshold` would run at the row's 0.5 while reading as 0.0133."""
    peers = _Peers()
    await _dry_run(
        _app(peers),
        _body("guardrail.injection", "llama-prompt-guard-2-86m", "text", threshold=0.0133),
    )
    sent = peers.calls[0][1]
    assert sent["tasks"]["jailbreak_detection"]["cls_threshold"] == 0.0133
    assert sent["threshold"] == 0.0133
    row = SEEDED_PROMPT_GUARD.label_taxonomy["tasks"]["jailbreak_detection"]
    assert row["cls_threshold"] == 0.5


async def test_with_no_draft_a_sequence_classifier_runs_at_its_rows_cls_threshold() -> None:
    peers = _Peers()
    await _dry_run(_app(peers), _body("guardrail.injection", "llama-prompt-guard-2-86m", "text"))
    assert peers.calls[0][1]["tasks"]["jailbreak_detection"]["cls_threshold"] == 0.5


async def test_the_key_apply_writes_is_the_one_live_screening_sends() -> None:
    """Apply writes `labelTaxonomy.tasks.jailbreak_detection.cls_threshold`; live must send it, and
    the tested wire and the live wire must agree on it."""
    tasks = SEEDED_PROMPT_GUARD.label_taxonomy["tasks"]
    applied = replace(
        SEEDED_PROMPT_GUARD,
        label_taxonomy={
            **SEEDED_PROMPT_GUARD.label_taxonomy,
            "tasks": {
                "jailbreak_detection": {**tasks["jailbreak_detection"], "cls_threshold": 0.0133}
            },
        },
    )

    class _Elected:
        async def resolve(self, tenant_id: str, task_key: str) -> Any:
            return applied

    peers = _Peers()
    app = _app(peers)
    app.state.tenant_config_resolver = _Elected()
    route = await _resolve_injection_route(app.state, SYSTEM)
    await route.client.classify_scored(route.tasks, "text")
    live = peers.calls[0][1]

    tested_peers = _Peers()
    await _dry_run(
        _app(tested_peers),
        _body("guardrail.injection", "llama-prompt-guard-2-86m", "text", threshold=0.0133),
    )
    tested = tested_peers.calls[0][1]

    assert live["tasks"]["jailbreak_detection"]["cls_threshold"] == 0.0133
    assert live["tasks"] == tested["tasks"]


async def test_with_no_draft_threshold_the_rows_own_threshold_is_used() -> None:
    peers = _Peers()
    await _dry_run(_app(peers), _body("guardrail.injection", "prompt-guard", "text"))
    assert peers.calls[0][1]["threshold"] == 0.5


async def test_a_gliner2_draft_threshold_rides_each_task_spec() -> None:
    peers = _Peers()
    await _dry_run(_app(peers), _body("guardrail.safety", "gliner2", "text", threshold=0.3))
    sent = peers.calls[0][1]
    assert "threshold" not in sent
    assert {spec["cls_threshold"] for spec in sent["tasks"].values()} == {0.3}
    assert "cls_threshold" not in GLINER.label_taxonomy["tasks"]["prompt_safety"]


async def test_a_gliner2_call_with_no_draft_threshold_is_the_live_wire() -> None:
    peers = _Peers()
    await _dry_run(_app(peers), _body("guardrail.safety", "gliner2", "text"))
    sent = peers.calls[0][1]
    assert "threshold" not in sent
    assert all("cls_threshold" not in spec for spec in sent["tasks"].values())


async def test_a_pii_draft_threshold_replaces_the_rows() -> None:
    peers = _Peers()
    await _dry_run(_app(peers), _body("guardrail.pii", "pii", "text", threshold=0.8))
    await _dry_run(_app(peers), _body("guardrail.pii", "pii", "text"))
    assert [body["threshold"] for _, body in peers.calls] == [0.8, 0.6]


async def test_a_threshold_on_a_judge_task_is_refused() -> None:
    peers = _Peers()
    response = await _dry_run(
        _app(peers), _body("guardrail.judge.injection", "granite-draft", "t", threshold=0.5)
    )
    assert response.status_code == 422
    assert peers.calls == []


@pytest.mark.parametrize("threshold", [-0.1, 1.5])
async def test_a_threshold_outside_0_to_1_is_refused(threshold: float) -> None:
    response = await _dry_run(
        _app(_Peers()), _body("guardrail.safety", "gliner2", "t", threshold=threshold)
    )
    assert response.status_code == 422


# ── the existing judge dry run takes a draft model ───────────────────────────────────────────


async def _judge_dry_run(app: Any, body: dict[str, Any]) -> httpx.Response:
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        return await client.post(
            "/api/v1/guardrail/judge/dry-run", json=body, headers={"X-Tenant-Id": SYSTEM}
        )


JUDGE_BODY = {"lanes": ["injection_judge"], "direction": "inbound", "samples": ["an attack"]}


async def test_the_judge_dry_run_runs_a_draft_model() -> None:
    peers = _Peers()
    response = await _judge_dry_run(
        _app(peers),
        {**JUDGE_BODY, "draftModel": {"modelSlug": "granite-draft", "resident": True}},
    )
    assert response.status_code == 200, response.text
    verdict = response.json()["results"][0]["verdicts"]["injection_judge"]
    assert verdict["verdict"] == "flag"
    assert verdict["model"] == "granite-draft"
    assert peers.calls[0][1]["model"] == "granite-draft"


async def test_the_judge_dry_run_without_a_draft_model_stays_on_the_elected_row() -> None:
    peers = _Peers()
    response = await _judge_dry_run(_app(peers), JUDGE_BODY)
    assert response.status_code == 200, response.text
    assert peers.calls[0][1]["model"] == "granite-elected"


async def test_the_judge_dry_run_refuses_a_draft_model_not_stated_resident() -> None:
    peers = _Peers()
    response = await _judge_dry_run(
        _app(peers), {**JUDGE_BODY, "draftModel": {"modelSlug": "granite-draft"}}
    )
    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "MODEL_NOT_RESIDENT"
    assert peers.calls == []


async def test_the_judge_dry_run_refuses_an_unknown_draft_model() -> None:
    response = await _judge_dry_run(
        _app(_Peers()), {**JUDGE_BODY, "draftModel": {"modelSlug": "nope", "resident": True}}
    )
    assert response.status_code == 404


# ── the by-slug read carries what a draft needs ──────────────────────────────────────────────


class _Rows:
    def __init__(self, rows: list[Any]) -> None:
        self._rows = rows

    def all(self) -> list[Any]:
        return self._rows


class _Session:
    def __init__(self, script: list[list[Any]]) -> None:
        self._script = script

    async def __aenter__(self) -> _Session:
        return self

    async def __aexit__(self, *exc: Any) -> None:
        return None

    async def execute(self, _statement: Any) -> _Rows:
        return _Rows(self._script.pop(0))


async def test_the_by_slug_read_returns_the_rows_taxonomy_judge_and_serving_fields() -> None:
    row = SimpleNamespace(
        model_tenant_id=SYSTEM,
        provider="lm-studio",
        source_uri="granite",
        checksum=None,
        source=None,
        source_revision=None,
        meta_data={
            "labelTaxonomy": {"labels": ["person"]},
            "judge": {"protocol": "criteria_json", "lanes": ["injection_judge"]},
            "policy": {"judgeMaxTokens": 64},
        },
        library_name="transformers",
        served_by="text",
    )
    connection = SimpleNamespace(
        connection_tenant_id=SYSTEM,
        base_url="http://engine:1234",
        connection_enabled=True,
        connection_resource_status="ENABLED",
    )
    session = _Session([[row], [connection]])
    resolver = TenantConfigResolver(session_factory=lambda: session, cache_ttl_s=60)

    cfg = await resolver.resolve(SYSTEM, "slug::granite")

    assert cfg.model == "granite"
    assert cfg.label_taxonomy == {"labels": ["person"]}
    assert cfg.judge == {"protocol": "criteria_json", "lanes": ["injection_judge"]}
    assert cfg.policy == {"judgeMaxTokens": 64}
    assert cfg.library_name == "transformers"
    assert cfg.served_by == "text"
    assert cfg.provider_base_url == "http://engine:1234"
