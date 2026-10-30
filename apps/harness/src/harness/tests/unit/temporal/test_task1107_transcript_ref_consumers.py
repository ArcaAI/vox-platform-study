"""TASK-1107 — every consumer of the workflow's transcript resolves the claim-check ref.

``document:start`` now starts ``HarnessDocWorkflow`` with ``transcript_text=""`` and a
``transcript_ref``. Two properties keep that safe:

* the workflow body forwards the ref (never dereferences it — I/O lives in activities) to every
  activity that used to receive the inline text; and
* each of those activities resolves inline-or-ref at its edge, so NER and the sensors see the
  SAME text they saw when it travelled inline.
"""

from __future__ import annotations

import uuid
from typing import Any

import pytest
from temporalio.contrib.pydantic import pydantic_data_converter
from temporalio.testing import ActivityEnvironment, WorkflowEnvironment
from temporalio.worker import Worker

from harness.core.config import ClaimCheckConfig, Settings
from harness.temporal import activities
from harness.temporal.claim_check import (
    InMemoryBlobStore,
    resolve_claim_check_location,
    store_blob,
)
from harness.temporal.models import (
    ApprovalSignal,
    HarnessDocWorkflowInput,
    RunInferentialSensorsInput,
    RunSensorsInput,
)
from harness.temporal.workflows import HarnessDocWorkflow
from harness.tests.unit.temporal._harness_stubs import (
    StubConfig,
    StubRecorder,
    make_stub_activities,
)

_TRANSCRIPT = "Doctor: any chest pain? Patient: yes, since Tuesday."
_BUCKET = "harness-claim-check"
_TENANT = "11111111-1111-1111-1111-111111111111"
_NOTE = '{"subjective": "s", "objective": "o", "assessment": "a", "plan": "p"}'


async def _ref(store: InMemoryBlobStore):
    return await store_blob(_TRANSCRIPT, store=store, bucket=_BUCKET, key_prefix=_TENANT)


@pytest.mark.asyncio
async def test_the_workflow_forwards_the_ref_and_never_the_inline_text():
    store = InMemoryBlobStore()
    ref = await _ref(store)
    recorder = StubRecorder()
    config = StubConfig(verdicts=["PASS"])
    async with await WorkflowEnvironment.start_time_skipping(
        data_converter=pydantic_data_converter
    ) as env:
        tq = f"harness-test-{uuid.uuid4()}"
        async with Worker(
            env.client,
            task_queue=tq,
            workflows=[HarnessDocWorkflow],
            activities=make_stub_activities(config, recorder),
        ):
            handle = await env.client.start_workflow(
                HarnessDocWorkflow.run,
                HarnessDocWorkflowInput(
                    consultation_id="c-1",
                    tenant_id=_TENANT,
                    user_id="u-1",
                    job_id="job-1",
                    context_item_id="ctx-t1",
                    transcript_text="",
                    transcript_ref=ref,
                ),
                id=f"harness-doc-{uuid.uuid4()}",
                task_queue=tq,
            )
            await handle.signal(
                HarnessDocWorkflow.approval,
                ApprovalSignal(
                    decision="SIGNED",
                    clinician_id="doc-1",
                    context_item_version_id="v-1",
                    attestation_hash="h-1",
                ),
            )
            await handle.result()

    ner = recorder.extract_entities_inputs[0]
    assert (ner.text, ner.text_ref) == ("", ref)
    sensors: list[Any] = [*recorder.run_sensors_inputs, *recorder.inferential_inputs]
    assert sensors, "the sensor activities must have run"
    for payload in sensors:
        assert (payload.transcript_text, payload.transcript_text_ref) == ("", ref)


@pytest.fixture
def env() -> ActivityEnvironment:
    return ActivityEnvironment()


def _pin_store(monkeypatch: pytest.MonkeyPatch, store: InMemoryBlobStore) -> None:
    settings = Settings(claim_check=ClaimCheckConfig(enabled=True, store="memory"))
    monkeypatch.setattr(activities, "get_settings", lambda: settings)

    async def _open(cc, ref=None):
        return store, resolve_claim_check_location(None, cc)

    monkeypatch.setattr(activities, "open_store", _open)

    async def _absent() -> None:
        return None

    monkeypatch.setattr(activities, "_config_snapshot", _absent)


@pytest.mark.asyncio
async def test_extract_entities_ner_reads_the_transcript_through_the_ref(env, monkeypatch):
    from harness.temporal.models import ExtractEntitiesInput

    store = InMemoryBlobStore()
    ref = await _ref(store)
    _pin_store(monkeypatch, store)
    seen: dict[str, str] = {}

    class _Nlp:
        async def classify_tokens_raw(self, text: str, **_k: Any) -> dict[str, Any]:
            seen["text"] = text
            return {"entities": []}

    class _Api:
        async def resolve_task_model(self, *_a: Any, **_k: Any) -> dict[str, Any]:
            return {"slug": "m", "taskType": "TOKEN_CLASSIFICATION", "sourceUri": "m/ner"}

    monkeypatch.setattr(activities, "_nlp_client", lambda s: _Nlp())
    monkeypatch.setattr(activities, "_api_client", lambda s: _Api())
    await env.run(
        activities.extract_entities,
        ExtractEntitiesInput(tenant_id=_TENANT, text="", text_ref=ref),
    )
    assert seen["text"] == _TRANSCRIPT


@pytest.mark.asyncio
async def test_run_sensors_sees_the_transcript_through_the_ref(env, monkeypatch):
    store = InMemoryBlobStore()
    ref = await _ref(store)
    _pin_store(monkeypatch, store)
    seen: dict[str, str] = {}
    real = activities.run_computational_sensors

    def _spy(**kwargs: Any):
        seen["transcript"] = kwargs["transcript_text"]
        return real(**kwargs)

    monkeypatch.setattr(activities, "run_computational_sensors", _spy)
    await env.run(
        activities.run_sensors,
        RunSensorsInput(note_text=_NOTE, transcript_text="", transcript_text_ref=ref),
    )
    assert seen["transcript"] == _TRANSCRIPT


@pytest.mark.asyncio
async def test_run_inferential_sensors_resolves_the_transcript_before_the_egress_guard(
    env, monkeypatch
):
    store = InMemoryBlobStore()
    ref = await _ref(store)
    _pin_store(monkeypatch, store)
    guarded: list[str] = []

    def _capture(**kwargs: Any):
        guarded.append(kwargs["transcript_text"])
        raise activities.PhiEgressBlocked(provider="openai_compat", reason="pinned")

    monkeypatch.setattr(activities, "ensure_inferential_egress_safe", _capture)
    monkeypatch.setattr(activities, "_safety_screen_client", lambda *_a, **_k: None)
    out = await env.run(
        activities.run_inferential_sensors,
        RunInferentialSensorsInput(
            tenant_id=_TENANT,
            note_text=_NOTE,
            transcript_text="",
            transcript_text_ref=ref,
            judge_provider="openai_compat",
            judge_model="stub-judge",
            safety_enabled=False,
        ),
    )
    assert out.degraded is True
    assert guarded and guarded[0] == _TRANSCRIPT
