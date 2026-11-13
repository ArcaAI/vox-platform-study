"""TASK-1181 — a note asked for in English comes back in English, or is flagged.

The summary model (gemma-4-e2b-it-qat, Q4) breaks the "write in English" rule on a few percent of
notes, mostly by carrying Malayalam script into an English note. ``GenerateRequest.output_language``
(``{tag, enforce}``) asks this service to check the finished text:

* Indic script (U+0900–U+0DFF) at or below ``maxIndicChars`` → ``clean``;
* above it → ONE translate-only repair on the same provider and model, temperature 0, reasoning
  off, accepted only when it is clean AND keeps every number of the original → ``repaired``;
  otherwise the ORIGINAL is returned → ``unresolved`` (persist and flag, OD-3);
* ``consultation.summary.outputLanguageGuard.enabled: false`` → ``skipped``;
* a stream is never rewritten: its terminal frame reports ``clean`` or ``unresolved``.

The repair never sends re-identified PHI to a provider the original call pseudonymized: it runs on
the provider-side (pre-restore) text and is restored afterwards.

Hermetic: the provider is a scripted spy, guardrail a permissive stub.
"""

from __future__ import annotations

import asyncio
import json
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient

from text.models.requests import GenerateRequest
from text.models.stream import StreamChunk

_ML = "പനി"  # Malayalam "fever", 3 code points
_EN_LANG = {"tag": "en", "enforce": True}
_AGENT = "casenote-finalization"


# ── fakes ────────────────────────────────────────────────────────────────────


class _ScriptedProvider:
    """Returns its replies in order; an Exception in the script is raised instead."""

    def __init__(
        self, *replies: Any, completion_tokens: int = 40, repair_delay_s: float = 0.0
    ) -> None:
        self.replies = list(replies)
        self.requests: list[GenerateRequest] = []
        self.completion_tokens = completion_tokens
        self.repair_delay_s = repair_delay_s
        self.generate_stream = None

    async def generate(self, request: GenerateRequest):
        self.requests.append(request)
        if len(self.requests) > 1 and self.repair_delay_s:
            await asyncio.sleep(self.repair_delay_s)
        reply = self.replies.pop(0)
        if isinstance(reply, BaseException):
            raise reply
        usage = {
            "prompt_tokens": 100,
            "completion_tokens": self.completion_tokens,
            "total_tokens": 100 + self.completion_tokens,
        }
        return reply, "", usage


class _Guardrail:
    """Allows everything; finds no spans (``known_phi`` alone drives cloud pseudonymization)."""

    async def screen_inbound(self, **_: Any) -> dict[str, Any]:
        return {"allowed": True, "reason": "screened", "pii_spans": []}

    async def validate(self, *_: Any, **__: Any) -> dict[str, Any]:
        return {
            "allowed": True,
            "is_medical": True,
            "confidence": 1.0,
            "reason": "medical_validation_completed",
        }

    def __init__(self, *verdicts: dict[str, Any]) -> None:
        self.verdicts = list(verdicts)
        self.screened: list[str] = []

    async def screen_output(self, response: str, **_: Any) -> dict[str, Any]:
        self.screened.append(response)
        if self.verdicts:
            return self.verdicts.pop(0)
        return {"allowed": True, "reason": "output_screened", "raw": {"decision": "allow"}}


def _registry(provider: Any) -> MagicMock:
    registry = MagicMock()
    registry.get.return_value = provider
    registry.list_providers.return_value = ["lm-studio", "azure"]
    return registry


def _task_manager() -> AsyncMock:
    tm = AsyncMock()
    tm.create_task = AsyncMock(return_value=MagicMock(task_id="task-1"))
    tm.update_task = AsyncMock()
    tm.append_chunk = AsyncMock()
    tm.append_batch = AsyncMock()
    tm.is_cancel_requested = AsyncMock(return_value=False)
    return tm


@pytest_asyncio.fixture
async def make_client():
    clients: list[AsyncClient] = []

    async def _build(provider: Any, *, guard: Any = None, guardrail: Any = None) -> AsyncClient:
        from text.main import create_app

        app = create_app()
        app.state.provider_registry = _registry(provider)
        app.state.task_manager = _task_manager()
        app.state.guardrail_client = guardrail if guardrail is not None else _Guardrail()
        if guard is not None:
            app.state.output_language_guard = guard
        client = AsyncClient(transport=ASGITransport(app=app), base_url="http://test")
        clients.append(client)
        return client

    yield _build
    for c in clients:
        await c.aclose()


def _body(provider: str = "lm-studio", **extra: Any) -> dict[str, Any]:
    return {
        "provider": provider,
        "model": "gemma-4-e2b-it-qat",
        "prompt": "Write the note.",
        "temperature": 0.7,
        "agent_slug": _AGENT,
        **extra,
    }


def _guard_total(outcome: str, *, provider: str = "lm-studio", agent: str = _AGENT) -> float:
    from text.core.metrics import OUTPUT_LANGUAGE_GUARD_TOTAL

    return OUTPUT_LANGUAGE_GUARD_TOTAL.labels(
        provider=provider, model="gemma-4-e2b-it-qat", agent_slug=agent, outcome=outcome
    )._value.get()


@pytest.fixture
def attempt_rows(monkeypatch) -> list[dict[str, Any]]:
    import text.services.attempt_meter as meter

    rows: list[dict[str, Any]] = []
    monkeypatch.setattr(meter, "emit_attempt", lambda **fields: rows.append(fields))
    return rows


# ── pure helpers ─────────────────────────────────────────────────────────────


def test_counts_only_the_indic_blocks() -> None:
    from text.core.output_language_guard import count_indic

    assert count_indic("Fever for 3 days.") == 0
    assert count_indic(f"Fever ({_ML}) — हिंदी") == 3 + 5
    # U+0E00 (Thai) is outside the guarded range.
    assert count_indic("ก") == 0


def test_number_tokens_must_survive_with_the_same_multiplicity() -> None:
    from text.core.output_language_guard import numbers_preserved

    original = f"BP 120/80, paracetamol 500 mg x 3 days, 3 tabs, temp 38.5 ({_ML})"
    assert numbers_preserved(original, "BP 120/80, paracetamol 500 mg x 3 days, 3 tabs, temp 38.5")
    assert not numbers_preserved(original, "BP 120/80, paracetamol 650 mg x 3 days, 3 tabs, 38.5")
    # One "3" dropped: the multiplicity differs.
    assert not numbers_preserved(original, "BP 120/80, paracetamol 500 mg x 3 days, temp 38.5")


def test_guard_applies_only_to_an_enforced_latin_script_tag() -> None:
    from text.core.output_language_guard import guard_applies
    from text.models.requests import OutputLanguage

    assert guard_applies(OutputLanguage(tag="en", enforce=True))
    assert guard_applies(OutputLanguage(tag="en-IN", enforce=True))
    assert not guard_applies(OutputLanguage(tag="en", enforce=False))
    assert not guard_applies(OutputLanguage(tag="ml", enforce=True))


# ── the setting ──────────────────────────────────────────────────────────────


def test_setting_is_read_from_the_effective_config_settings_block() -> None:
    from text.core.effective_config import EffectiveConfigSnapshot
    from text.core.output_language_guard import OUTPUT_LANGUAGE_GUARD_KEY

    snapshot = EffectiveConfigSnapshot(
        raw={
            "settings": {
                OUTPUT_LANGUAGE_GUARD_KEY: {
                    "value": {"enabled": False, "maxIndicChars": 4},
                    "dataType": "json",
                    "source": "db",
                }
            }
        },
        ok=True,
    )
    config = snapshot.output_language_guard()
    assert (config.enabled, config.max_indic_chars) == (False, 4)


@pytest.mark.parametrize(
    "settings",
    [
        None,
        {},
        {"consultation.summary.outputLanguageGuard": {"value": "garbage"}},
        {
            "consultation.summary.outputLanguageGuard": {
                "value": {"enabled": "no", "maxIndicChars": -1}
            }
        },
    ],
)
def test_absent_or_unreadable_setting_opens_to_the_default(settings: Any) -> None:
    from text.core.effective_config import EffectiveConfigSnapshot

    raw = {} if settings is None else {"settings": settings}
    config = EffectiveConfigSnapshot(raw=raw, ok=True).output_language_guard()
    assert (config.enabled, config.max_indic_chars) == (True, 0)


def test_platform_posture_refresh_publishes_the_guard_config_on_app_state() -> None:
    from text.core.effective_config import EffectiveConfigSnapshot
    from text.core.output_language_guard import OUTPUT_LANGUAGE_GUARD_KEY
    from text.services.runtime_limits import apply_platform_posture

    state = SimpleNamespace()
    snapshot = EffectiveConfigSnapshot(
        raw={"settings": {OUTPUT_LANGUAGE_GUARD_KEY: {"value": {"enabled": False}}}}, ok=True
    )
    apply_platform_posture(snapshot, state)
    assert state.output_language_guard.enabled is False


# ── /generate ────────────────────────────────────────────────────────────────


async def test_indic_output_is_repaired_once_and_numbers_kept(make_client, attempt_rows) -> None:
    from text.core.output_language_guard import REPAIR_INSTRUCTION

    original = f"Fever for 3 days ({_ML}). Paracetamol 500 mg."
    repaired = "Fever for 3 days. Paracetamol 500 mg."
    provider = _ScriptedProvider(original, repaired, completion_tokens=400)
    client = await make_client(provider)
    before = _guard_total("repaired")

    resp = await client.post(
        "/api/v1/generate", json=_body(output_language=_EN_LANG, reasoning={"enabled": True})
    )

    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data["content"] == repaired
    assert data["stats"]["output_language"] == {
        "status": "repaired",
        "indic_chars_before": 3,
        "indic_chars_after": 0,
    }
    assert len(provider.requests) == 2
    repair = provider.requests[1]
    assert repair.provider == "lm-studio" and repair.model == "gemma-4-e2b-it-qat"
    assert repair.system_prompt == REPAIR_INSTRUCTION
    assert repair.prompt == original
    assert repair.temperature == 0
    assert repair.reasoning is not None and repair.reasoning.enabled is False
    assert repair.max_tokens == 600  # 400 completion tokens x 1.5
    assert repair.output_language is None
    assert _guard_total("repaired") == before + 1
    # The repair is its own attempt row, beside the generation's.
    operations = [row["operation"] for row in attempt_rows]
    assert operations == ["generate", "output_language.repair"]


async def test_repair_max_tokens_has_a_floor(make_client) -> None:
    from text.core.output_language_guard import REPAIR_MAX_TOKENS_FLOOR

    provider = _ScriptedProvider(f"ok {_ML}", "ok", completion_tokens=2)
    client = await make_client(provider)
    await client.post("/api/v1/generate", json=_body(output_language=_EN_LANG))
    assert provider.requests[1].max_tokens == REPAIR_MAX_TOKENS_FLOOR


async def test_reasoning_off_wins_over_a_pinned_reasoning_effort(make_client) -> None:
    provider = _ScriptedProvider(f"ok {_ML}", "ok")
    client = await make_client(provider)
    await client.post(
        "/api/v1/generate",
        json=_body(output_language=_EN_LANG, extra={"reasoning_effort": "high", "ttl": 60}),
    )
    repair = provider.requests[1]
    assert repair.extra == {"ttl": 60}
    assert repair.reasoning is not None and repair.reasoning.enabled is False


async def test_clean_output_makes_no_repair_call(make_client) -> None:
    provider = _ScriptedProvider("Fever for 3 days.")
    client = await make_client(provider)
    before = _guard_total("clean")

    resp = await client.post("/api/v1/generate", json=_body(output_language=_EN_LANG))

    assert resp.status_code == 200, resp.text
    assert len(provider.requests) == 1
    assert resp.json()["stats"]["output_language"] == {
        "status": "clean",
        "indic_chars_before": 0,
        "indic_chars_after": 0,
    }
    assert _guard_total("clean") == before + 1


async def test_threshold_is_the_configured_max(make_client) -> None:
    from text.core.output_language_guard import OutputLanguageGuardConfig

    provider = _ScriptedProvider(f"Fever ({_ML}).")
    client = await make_client(provider, guard=OutputLanguageGuardConfig(max_indic_chars=3))

    resp = await client.post("/api/v1/generate", json=_body(output_language=_EN_LANG))

    assert len(provider.requests) == 1
    assert resp.json()["stats"]["output_language"]["status"] == "clean"


@pytest.mark.parametrize(
    "repair_reply",
    [
        pytest.param("Fever for 4 days. Paracetamol 500 mg.", id="number-changed"),
        pytest.param("Fever for some days. Paracetamol 500 mg.", id="number-dropped"),
        pytest.param(f"Fever for 3 days ({_ML}). Paracetamol 500 mg.", id="still-indic"),
        pytest.param(TimeoutError("slow"), id="repair-timeout"),
        pytest.param(RuntimeError("engine down"), id="repair-error"),
    ],
)
async def test_a_failed_repair_keeps_the_original_and_is_unresolved(
    make_client, repair_reply: Any
) -> None:
    original = f"Fever for 3 days ({_ML}). Paracetamol 500 mg."
    provider = _ScriptedProvider(original, repair_reply)
    client = await make_client(provider)
    before = _guard_total("unresolved")

    resp = await client.post("/api/v1/generate", json=_body(output_language=_EN_LANG))

    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert data["content"] == original
    assert data["stats"]["output_language"] == {
        "status": "unresolved",
        "indic_chars_before": 3,
        "indic_chars_after": 3,
    }
    assert len(provider.requests) == 2
    assert _guard_total("unresolved") == before + 1


async def test_a_json_note_repaired_into_non_json_is_unresolved(make_client) -> None:
    original = json.dumps({"assessment": f"fever 3 days ({_ML})"}, ensure_ascii=False)
    provider = _ScriptedProvider(original, "assessment: fever 3 days")
    client = await make_client(provider)

    resp = await client.post(
        "/api/v1/generate",
        json=_body(output_language=_EN_LANG, response_format={"type": "json"}),
    )

    assert resp.json()["content"] == original
    assert resp.json()["stats"]["output_language"]["status"] == "unresolved"
    # The repair asked for the same output format.
    assert provider.requests[1].response_format is not None
    assert provider.requests[1].response_format.type == "json"


async def test_guard_disabled_by_setting_is_skipped(make_client) -> None:
    from text.core.output_language_guard import OutputLanguageGuardConfig

    provider = _ScriptedProvider(f"Fever ({_ML}).")
    client = await make_client(provider, guard=OutputLanguageGuardConfig(enabled=False))
    before = _guard_total("skipped")

    resp = await client.post("/api/v1/generate", json=_body(output_language=_EN_LANG))

    assert len(provider.requests) == 1
    assert resp.json()["content"] == f"Fever ({_ML})."
    assert resp.json()["stats"]["output_language"] == {
        "status": "skipped",
        "indic_chars_before": 3,
        "indic_chars_after": 3,
    }
    assert _guard_total("skipped") == before + 1


async def test_a_non_latin_target_is_skipped(make_client) -> None:
    provider = _ScriptedProvider(f"{_ML}.")
    client = await make_client(provider)

    resp = await client.post(
        "/api/v1/generate", json=_body(output_language={"tag": "ml", "enforce": True})
    )

    assert len(provider.requests) == 1
    assert resp.json()["stats"]["output_language"]["status"] == "skipped"


async def test_no_field_means_no_check_and_no_stats_key(make_client) -> None:
    provider = _ScriptedProvider(f"Fever ({_ML}).")
    client = await make_client(provider)

    resp = await client.post("/api/v1/generate", json=_body())

    assert resp.status_code == 200, resp.text
    assert len(provider.requests) == 1
    data = resp.json()
    assert data["content"] == f"Fever ({_ML})."
    assert "output_language" not in data["stats"]


async def test_a_missing_agent_slug_is_labelled_unknown(make_client) -> None:
    provider = _ScriptedProvider("Fever.")
    client = await make_client(provider)
    before = _guard_total("clean", agent="unknown")

    body = _body(output_language=_EN_LANG)
    del body["agent_slug"]
    await client.post("/api/v1/generate", json=body)

    assert _guard_total("clean", agent="unknown") == before + 1


async def test_the_cache_stores_the_guarded_content(make_client) -> None:
    import fakeredis.aioredis as fakeasync

    provider = _ScriptedProvider(f"Fever 3 days ({_ML}).", "Fever 3 days.")
    redis = fakeasync.FakeRedis()
    client = await make_client(provider)
    client._transport.app.state.redis = redis  # type: ignore[attr-defined]

    await client.post(
        "/api/v1/generate",
        json=_body(output_language=_EN_LANG),
        headers={"Idempotency-Key": "k-1181"},
    )
    keys = await redis.keys("text:idem:*")
    cached = json.loads(await redis.get(keys[0]))
    assert cached["content"] == "Fever 3 days."
    assert cached["stats"]["output_language"]["status"] == "repaired"


# ── PHI: the repair never sends re-identified text to a pseudonymized provider ──


async def test_cloud_repair_runs_on_the_pseudonymized_text(make_client) -> None:
    provider = _ScriptedProvider(
        f"Note for [PATIENT_NAME_1]: fever 3 days ({_ML}).",
        "Note for [PATIENT_NAME_1]: fever 3 days.",
    )
    guardrail = _Guardrail()
    client = await make_client(provider, guardrail=guardrail)

    resp = await client.post(
        "/api/v1/generate",
        json=_body(
            "azure",
            prompt="Summarise the visit of John Doe.",
            known_phi=[{"label": "patient_name", "value": "John Doe"}],
            output_language=_EN_LANG,
        ),
    )

    assert resp.status_code == 200, resp.text
    assert len(provider.requests) == 2
    repair = provider.requests[1]
    for text in (repair.prompt, repair.system_prompt or ""):
        assert "John Doe" not in text
    assert "[PATIENT_NAME_1]" in repair.prompt
    # The model is told to keep the placeholder tokens, as the original call was.
    assert "[PERSON_1]" in (repair.system_prompt or "")
    assert repair.known_phi is None
    data = resp.json()
    assert data["content"] == "Note for John Doe: fever 3 days."
    assert data["stats"]["output_language"]["status"] == "repaired"
    # The repair passed the same post-receive gate, on its pseudonymized form.
    assert guardrail.screened[-1] == "Note for [PATIENT_NAME_1]: fever 3 days."
    assert all("John Doe" not in screened for screened in guardrail.screened)


# ── streams are reported, never rewritten ────────────────────────────────────


def _stream_provider(*pieces: str) -> Any:
    calls: list[GenerateRequest] = []

    async def stream(request: GenerateRequest):
        calls.append(request)
        for piece in pieces:
            yield StreamChunk(type="chunk", content=piece)
        yield StreamChunk(type="usage", data={"prompt_tokens": 3, "completion_tokens": 4})
        yield StreamChunk(type="done", data={"finish_reason": "stop"})

    provider = AsyncMock()
    provider.generate_stream = stream
    provider.calls = calls
    return provider


async def _run_stream(provider: Any, **request: Any) -> AsyncMock:
    from text.api.endpoints.generate import _run_streaming_generation

    tm = _task_manager()
    await _run_streaming_generation(
        tm,
        provider,
        "g-1",
        GenerateRequest(
            prompt="Write the note.",
            provider="lm-studio",
            model="gemma-4-e2b-it-qat",
            stream=True,
            agent_slug=_AGENT,
            **request,
        ),
        provider_name="lm-studio",
        model="gemma-4-e2b-it-qat",
        tenant_id="t",
        app_state=SimpleNamespace(),
    )
    return tm


async def test_stream_terminal_reports_unresolved_without_rewriting() -> None:
    provider = _stream_provider("Fever 3 days ", f"({_ML}).")
    before = _guard_total("unresolved")

    tm = await _run_stream(provider, output_language=_EN_LANG)

    assert len(provider.calls) == 1
    final = tm.update_task.await_args_list[-1].kwargs
    assert final["content"] == f"Fever 3 days ({_ML})."
    terminal = tm.append_chunk.await_args_list[-1].args[1]
    assert terminal.type == "done"
    assert terminal.data["stats"]["output_language"] == {
        "status": "unresolved",
        "indic_chars_before": 3,
        "indic_chars_after": 3,
    }
    assert _guard_total("unresolved") == before + 1


async def test_stream_terminal_reports_clean() -> None:
    tm = await _run_stream(_stream_provider("Fever 3 days."), output_language=_EN_LANG)
    terminal = tm.append_chunk.await_args_list[-1].args[1]
    assert terminal.data["stats"]["output_language"]["status"] == "clean"


async def test_stream_without_the_field_carries_no_stats() -> None:
    tm = await _run_stream(_stream_provider(f"Fever ({_ML})."))
    terminal = tm.append_chunk.await_args_list[-1].args[1]
    assert "stats" not in terminal.data


# ── the repair passes the same post-receive gate as the original ─────────────

_BLOCK = {
    "allowed": False,
    "reason": "response_safety",
    "raw": {"decision": "block", "reasons": ["response_safety"]},
    "evaluation_id": "eval-repair",
}
_ALLOW = {
    "allowed": True,
    "reason": "output_screened",
    "raw": {"decision": "allow"},
    "evaluation_id": "eval-original",
}


async def test_a_repair_the_gate_blocks_keeps_the_original_and_is_unresolved(make_client) -> None:
    original = f"Fever 3 days ({_ML})."
    provider = _ScriptedProvider(original, "Fever 3 days.")
    guardrail = _Guardrail(_ALLOW, _BLOCK)
    client = await make_client(provider, guardrail=guardrail)

    resp = await client.post("/api/v1/generate", json=_body(output_language=_EN_LANG))

    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert guardrail.screened == [original, "Fever 3 days."]
    assert data["content"] == original
    assert data["stats"]["output_language"]["status"] == "unresolved"
    # The blocked repair's notice does not describe the note returned.
    assert data["guardrail_notices"] == []


async def test_a_repair_the_gate_passes_is_kept(make_client) -> None:
    provider = _ScriptedProvider(f"Fever 3 days ({_ML}).", "Fever 3 days.")
    guardrail = _Guardrail()
    client = await make_client(provider, guardrail=guardrail)

    resp = await client.post("/api/v1/generate", json=_body(output_language=_EN_LANG))

    assert len(guardrail.screened) == 2
    assert resp.json()["content"] == "Fever 3 days."
    assert resp.json()["stats"]["output_language"]["status"] == "repaired"


async def test_a_clean_note_is_screened_once(make_client) -> None:
    guardrail = _Guardrail()
    client = await make_client(_ScriptedProvider("Fever 3 days."), guardrail=guardrail)
    await client.post("/api/v1/generate", json=_body(output_language=_EN_LANG))
    assert len(guardrail.screened) == 1


# ── billing and time include the repair ──────────────────────────────────────


@pytest.mark.parametrize(
    "repair_reply",
    [
        pytest.param("Fever 3 days.", id="accepted"),
        pytest.param("Fever 4 days.", id="rejected-still-billed"),
    ],
)
async def test_the_repair_tokens_are_billed(make_client, repair_reply: str) -> None:
    provider = _ScriptedProvider(f"Fever 3 days ({_ML}).", repair_reply, completion_tokens=40)
    client = await make_client(provider)

    resp = await client.post("/api/v1/generate", json=_body(output_language=_EN_LANG))

    data = resp.json()
    detail = data["usage_detail"]
    assert (detail["prompt_tokens"], detail["completion_tokens"], detail["total_tokens"]) == (
        200,
        80,
        280,
    )
    assert data["usage"] == {"prompt_tokens": 200, "completion_tokens": 80, "total_tokens": 280}
    # `stats` stays the generation call's own normalized record.
    assert data["stats"]["prompt_tokens"] == 100


async def test_no_repair_bills_one_call(make_client) -> None:
    client = await make_client(_ScriptedProvider("Fever 3 days.", completion_tokens=40))
    resp = await client.post("/api/v1/generate", json=_body(output_language=_EN_LANG))
    assert resp.json()["usage_detail"]["total_tokens"] == 140


async def test_the_repair_time_is_in_the_reported_latency(make_client) -> None:
    provider = _ScriptedProvider(f"Fever 3 days ({_ML}).", "Fever 3 days.", repair_delay_s=0.2)
    client = await make_client(provider)

    data = (await client.post("/api/v1/generate", json=_body(output_language=_EN_LANG))).json()

    assert data["latency_ms"] >= 200
    assert data["stats"]["total_ms"] >= 200
    assert data["usage_detail"]["total_ms"] >= 200
