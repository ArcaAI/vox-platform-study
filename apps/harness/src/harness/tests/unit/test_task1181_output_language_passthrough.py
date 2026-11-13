"""TASK-1181 lane C - the harness asks apps/text to enforce the note's output language.

Pinned here (README 5.2 / 5.3 / 5.6):

1. ``TextClient.generate`` / ``generate_stream`` put ``output_language`` in the request body ONLY
   when the caller gives it (absent = byte-identical body).
2. ``interpreter.core_agent`` sends ``{"tag": <platform output language>, "enforce": True}`` for
   NOTE-WRITING generations (durable lane, ``onEnd`` / ``once``, consultation-bound) and never for
   any other generation.
3. ``stats.output_language.status`` reaches the gateway draft body as ``outputLanguageStatus``
   (omitted when the text service reported none).
"""

from __future__ import annotations

import importlib
import json
from typing import Any

import httpx
import pytest

from harness.services.api_client import ApiClient
from harness.services.text_client import TextClient
from harness.temporal.interpreter.models import NodeActivityInput
from harness.temporal.interpreter.nodes import core

_TENANT = "10000000-0000-0000-0000-000000000001"
_RUN = "018f3a7c-5b84-7d19-9e63-0a2c8d5f7b43"
_CONSULTATION = "20000000-0000-0000-0000-000000000002"


# ---------------------------------------------------------------------------------------------
# 1. The wire body
# ---------------------------------------------------------------------------------------------


def _text_client(captured: list[dict[str, Any]]) -> TextClient:
    def _handler(request: httpx.Request) -> httpx.Response:
        captured.append(json.loads(request.content))
        return httpx.Response(200, json={"content": "ok", "model": "m", "provider": "lm-studio"})

    return TextClient(
        "http://text.test", service_token="t", transport=httpx.MockTransport(_handler)
    )


class TestTheWireBody:
    async def test_output_language_is_sent_when_given(self) -> None:
        captured: list[dict[str, Any]] = []
        await _text_client(captured).generate(
            tenant_id=_TENANT, prompt="p", output_language={"tag": "en", "enforce": True}
        )
        assert captured[0]["output_language"] == {"tag": "en", "enforce": True}

    async def test_the_body_is_byte_identical_without_it(self) -> None:
        with_none: list[dict[str, Any]] = []
        without: list[dict[str, Any]] = []
        await _text_client(with_none).generate(tenant_id=_TENANT, prompt="p", output_language=None)
        await _text_client(without).generate(tenant_id=_TENANT, prompt="p")
        assert "output_language" not in with_none[0]
        assert with_none == without


# ---------------------------------------------------------------------------------------------
# 2. Which nodes send it
# ---------------------------------------------------------------------------------------------


class _Result:
    content = "the note"
    provider = "lm-studio"
    model = "gemma"
    usage: dict[str, Any] = {}

    def __init__(self, stats: dict[str, Any] | None) -> None:
        self.stats = stats


def _wire(slug: str) -> dict[str, Any]:
    return {
        "agentId": "agent-1",
        "agentVersionId": "agent-1",
        "slug": slug,
        "versionNumber": 1,
        "task": "TEXT_GENERATION",
        "tenantId": _TENANT,
        "source": "tenant",
        "compiledConfig": {
            "task": "TEXT_GENERATION",
            "service": "llm",
            "model": {
                "id": "m-1",
                "slug": "lms",
                "provider": "lm-studio",
                "taskType": "TEXT_GENERATION",
            },
            "fallbacks": [],
            "instruction": {"systemPrompt": "Write the note."},
            "resolvedPrompt": {"source": "inline", "content": "Write the note."},
            "parameters": {},
            "inputSchema": {"type": "object"},
            "outputSchema": {"type": "object"},
            "tools": [],
        },
        "models": [
            {
                "role": "primary",
                "priority": 0,
                "slug": "lms",
                "sourceUri": "gemma",
                "provider": "lm-studio",
                "format": "GGUF",
                "tenantId": _TENANT,
            }
        ],
    }


def _payload(
    *, lane: str, cadence: str, consultation: bool, sandbox: bool = False
) -> NodeActivityInput:
    return NodeActivityInput(
        node_id="n_note",
        node_type="core.agent",
        config={
            "agentRef": {"slug": "any-agent"},
            "execution": {"lane": lane, "cadence": cadence},
        },
        tenant_id=_TENANT,
        sandbox=sandbox,
        bound_inputs={"in": "Doctor: hello. Patient: chest pain."},
        run_payload={"consultationId": _CONSULTATION, "userId": "u-1"} if consultation else {},
        run_id=_RUN,
        run_context={},
    )


@pytest.fixture
def run(monkeypatch: pytest.MonkeyPatch):
    calls: list[dict[str, Any]] = []
    drafts: list[Any] = []

    async def _noop(*_a: Any, **_k: Any) -> None:
        return None

    monkeypatch.setattr(core, "record_and_flush", _noop)
    monkeypatch.setattr(core, "record_generation_and_flush", _noop)

    async def _snapshot() -> Any:
        return None  # control plane unreachable -> English default

    class _Api:
        async def verify_governed_prompts(self, **_k: Any) -> dict[str, Any]:
            return {"governed": False, "policyVersion": None}

        async def get_policy(self, *_a: Any, **_k: Any) -> dict[str, Any]:
            return {"phiEnabled": False, "phiFailClosed": True}

    async def _persist(payload: Any) -> Any:
        drafts.append(payload)
        return type("R", (), {"context_item_id": "ci-1", "version_number": 1})()

    # `import_module` reads sys.modules, which is what core's function-local import reads too
    # (test_import_surface purges and re-imports harness.*; a dotted `import ... as` would not).
    activities = importlib.import_module("harness.temporal.activities")
    monkeypatch.setattr(activities, "persist_draft", _persist)
    monkeypatch.setattr(core, "_output_language_snapshot", _snapshot)

    async def _go(
        payload: NodeActivityInput, *, stats: dict[str, Any] | None = None
    ) -> tuple[Any, list[dict[str, Any]], list[Any]]:
        wire = _wire("any-agent")

        class _ApiR(_Api):
            async def resolve_agent(self, **_k: Any) -> dict[str, Any]:
                return wire

        class _Text:
            async def generate(self, **kwargs: Any) -> _Result:
                calls.append(kwargs)
                return _Result(stats)

        monkeypatch.setattr(core, "_api_client", lambda _s: _ApiR())
        monkeypatch.setattr(core, "_text_client", lambda _s: _Text())
        result = await core.interpreter_core_agent(payload)
        return result, calls, drafts

    return _go


_EN = {"tag": "en", "enforce": True}


class TestWhichNodesSendIt:
    @pytest.mark.parametrize("cadence", ["onEnd", "once"])
    async def test_a_durable_consultation_note_node_sends_it(self, run, cadence: str) -> None:
        _r, calls, _d = await run(_payload(lane="durable", cadence=cadence, consultation=True))
        assert calls[0]["output_language"] == _EN

    @pytest.mark.parametrize(
        ("lane", "cadence", "consultation"),
        [
            pytest.param("durable", "once", False, id="no consultation (classifier, API call)"),
            pytest.param("realtime", "perTurn", True, id="realtime running note"),
            pytest.param("realtime", "onStart", True, id="realtime warm start"),
            pytest.param("durable", "perTurn", True, id="per-turn step"),
        ],
    )
    async def test_every_other_generation_does_not(
        self, run, lane: str, cadence: str, consultation: bool
    ) -> None:
        _r, calls, _d = await run(_payload(lane=lane, cadence=cadence, consultation=consultation))
        assert "output_language" not in calls[0]


# ---------------------------------------------------------------------------------------------
# 3. The status reaches the draft
# ---------------------------------------------------------------------------------------------


class TestTheStatusReachesTheDraft:
    async def test_unresolved_is_sent_on_the_finalized_draft(self, run) -> None:
        stats = {"output_language": {"status": "unresolved", "indic_chars_before": 9}}
        _r, _c, drafts = await run(
            _payload(lane="durable", cadence="onEnd", consultation=True), stats=stats
        )
        assert drafts[0].output_language_status == "unresolved"

    async def test_no_status_means_none(self, run) -> None:
        _r, _c, drafts = await run(
            _payload(lane="durable", cadence="onEnd", consultation=True), stats={}
        )
        assert drafts[0].output_language_status is None

    async def test_an_unknown_status_is_dropped_not_forwarded(self, run) -> None:
        stats = {"output_language": {"status": "weird"}}
        _r, _c, drafts = await run(
            _payload(lane="durable", cadence="onEnd", consultation=True), stats=stats
        )
        assert drafts[0].output_language_status is None


class TestTheDraftBody:
    async def _post(self, **kwargs: Any) -> dict[str, Any]:
        sent: list[dict[str, Any]] = []

        def _handler(request: httpx.Request) -> httpx.Response:
            sent.append(json.loads(request.content))
            return httpx.Response(200, json={"contextItemId": "ci", "versionNumber": 1})

        client = ApiClient(
            "http://api.test", service_token="t", transport=httpx.MockTransport(_handler)
        )
        await client.persist_draft("c-1", tenant_id=_TENANT, content="note", **kwargs)
        return sent[0]

    async def test_outputLanguageStatus_is_on_the_body(self) -> None:  # noqa: N802
        body = await self._post(output_language_status="unresolved")
        assert body["outputLanguageStatus"] == "unresolved"

    async def test_it_is_absent_without_a_status(self) -> None:
        assert "outputLanguageStatus" not in await self._post()


# ---------------------------------------------------------------------------------------------
# 4. Streaming: the terminal `done` frame's stats
# ---------------------------------------------------------------------------------------------


class TestTheStreamKeepsTheDoneFrameStats:
    async def test_stats_output_language_survives_the_stream(self) -> None:
        sse = (
            'event: chunk\ndata: {"type":"chunk","content":"Hi"}\n\n'
            'event: done\ndata: {"type":"done","data":{"finish_reason":"stop",'
            '"stats":{"output_language":{"status":"unresolved","indic_chars_before":4}}}}\n\n'
        )

        def _handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(200, text=sse, headers={"content-type": "text/event-stream"})

        client = TextClient("http://text.test", transport=httpx.MockTransport(_handler))

        async def _ignore(_t: str) -> None:
            return None

        result = await client.generate_stream(tenant_id=_TENANT, prompt="p", on_delta=_ignore)
        assert core._output_language_status(result) == "unresolved"


# ---------------------------------------------------------------------------------------------
# 5. NotePlan: every section / repair call states it; one status for the draft
# ---------------------------------------------------------------------------------------------


class TestTheAggregate:
    @pytest.mark.parametrize(
        ("statuses", "expected"),
        [
            (["clean", "unresolved", "repaired"], "unresolved"),
            (["clean", "repaired"], "repaired"),
            (["clean", "skipped"], "clean"),
            (["skipped", "skipped"], "skipped"),
            ([None, "clean"], "clean"),
            ([None, None], None),
            ([], None),
        ],
    )
    def test_worst_wins(self, statuses: list[str | None], expected: str | None) -> None:
        from harness.temporal.interpreter.output_language import aggregate_output_language_status

        assert aggregate_output_language_status(statuses) == expected


def _scripted_text(statuses: list[str | None]):
    from harness.services.note_plan.models import NotePlanV1
    from harness.tests.unit.note_plan.test_executor_task1045 import (
        GROUPS,
        _answer,
        _raw,
        _Text,
    )

    raw = _raw(GROUPS)
    plan = NotePlanV1.model_validate(raw)
    text = _Text(
        script={
            plan.calls[0].directive: [_answer(["subjective", "objective"])],
            plan.calls[1].directive: [_answer(["assessment", "plan"])],
        }
    )
    original = text.generate
    queue = list(statuses)

    async def _generate(**kwargs: Any) -> Any:
        result = await original(**kwargs)
        status = queue.pop(0) if queue else None
        if status is not None:
            result.stats = {**(result.stats or {}), "output_language": {"status": status}}
        return result

    text.generate = _generate  # type: ignore[method-assign]
    return raw, text


class TestTheNotePlanActivity:
    @pytest.mark.parametrize(
        ("statuses", "expected"),
        [(["clean", "unresolved"], "unresolved"), ([None, None], None)],
    )
    async def test_sections_send_it_and_the_result_carries_one_status(
        self, monkeypatch: pytest.MonkeyPatch, statuses: list[str | None], expected: str | None
    ) -> None:
        from harness.tests.unit.note_plan.test_executor_task1045 import (
            _Api,
            _CapTraj,
            _env,
            _input,
            _wire,
            activities,
        )

        raw, text = _scripted_text(statuses)
        _wire(monkeypatch, api=_Api(raw), text=text, cap=_CapTraj())
        result = await _env().run(activities.execute_note_plan, _input(raw))
        assert [c["output_language"] for c in text.calls] == [_EN, _EN]
        assert result.output_language_status == expected


class TestTheNotePlanFinalizer:
    @pytest.mark.parametrize(
        ("statuses", "expected"),
        [(["repaired", "clean"], "repaired"), (["clean", "unresolved"], "unresolved")],
    )
    async def test_sections_send_it_and_the_draft_carries_one_status(
        self, monkeypatch: pytest.MonkeyPatch, statuses: list[str | None], expected: str
    ) -> None:
        from harness.tests.unit.note_plan.test_executor_task1045 import (
            _GOV_CONSULTATION,
            _GOV_TENANT,
            _CapTraj,
            _env,
            activities,
        )
        from harness.tests.unit.note_plan.test_finalizer_plan_from_handoff_task1045 import (
            _GovApi,
            _input,
        )

        raw, text = _scripted_text(statuses)
        raw["tenantId"] = _GOV_TENANT
        raw["consultationId"] = _GOV_CONSULTATION
        drafts: list[Any] = []

        async def _persist(payload: Any) -> Any:
            from harness.services.api_client import DraftResponse

            drafts.append(payload)
            return DraftResponse(context_item_id="ctx-1", version_number=1)

        monkeypatch.setattr(core, "_api_client", lambda _s: _GovApi(raw))
        monkeypatch.setattr(core, "_text_client", lambda _s: text)
        monkeypatch.setattr(activities, "_trajectory_api_client", lambda _s: _CapTraj())
        monkeypatch.setattr(activities, "persist_draft", _persist)
        ref = {"consultationId": _GOV_CONSULTATION, "mode": "final", "planId": raw["planId"]}
        seeded = {"text": "", "note_plan_ref": ref}
        payload = _input(
            bound={"in": ""}, nodes={"n_summary_new": seeded, "n_summary_revisit": seeded}
        )
        result = await _env().run(core.interpreter_core_agent, payload)
        assert result.status == "SUCCEEDED", result.reason
        assert [c["output_language"] for c in text.calls] == [_EN, _EN]
        assert drafts[0].output_language_status == expected


# ---------------------------------------------------------------------------------------------
# 6. The legacy `generate` activity (HarnessDocWorkflow's draft; both workflow call sites are drafts)
# ---------------------------------------------------------------------------------------------


class TestTheLegacyGenerateActivity:
    async def test_every_attempt_states_it_and_the_status_stays_on_the_result(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        from harness.core.provider_credentials import ProviderCredential  # noqa: F401
        from harness.services.text_client import TextGenerationResult, TextServiceError
        from harness.temporal import activities
        from harness.tests.unit.temporal.test_chain_retry_task1150 import _block
        from harness.tests.unit.temporal.test_chain_retry_task1150 import _input as generate_input

        calls: list[dict[str, Any]] = []

        class _Traj:
            async def report_trajectory(self, steps, *, idempotency_key=None):  # type: ignore[no-untyped-def]
                return type("R", (), {"accepted": len(steps)})()

        class _Chain:
            async def generate(self, **kwargs: Any) -> TextGenerationResult:
                calls.append(kwargs)
                if len(calls) == 1:
                    raise TextServiceError("down")
                return TextGenerationResult(
                    content="D",
                    model=kwargs["model"],
                    provider=kwargs["provider"],
                    finish_reason="stop",
                    stats={"output_language": {"status": "repaired"}},
                )

        async def _no_snapshot() -> None:
            return None

        monkeypatch.setattr(activities, "_config_snapshot", _no_snapshot)
        monkeypatch.setattr(activities, "_text_client", lambda _s: _Chain())
        monkeypatch.setattr(activities, "_trajectory_api_client", lambda _s: _Traj())
        from harness.tests.unit.note_plan.test_executor_task1045 import _env

        result = await _env().run(activities.generate, generate_input(text_fallback=_block()))
        assert len(calls) >= 2  # the primary lost, a fallback served
        assert all(c["output_language"] == _EN for c in calls)
        assert result.stats["output_language"]["status"] == "repaired"
