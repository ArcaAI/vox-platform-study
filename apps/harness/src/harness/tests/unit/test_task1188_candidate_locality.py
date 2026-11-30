"""TASK-1188 J2 / C-6 — the harness takes locality from the gateway candidate and derives nothing.

`LOCAL_DIRECT_TRANSPORTS` (a hardcoded list of engine transport names) is gone. The judge's PHI
screen, its attempt rows and the `/generate` stamp all follow the locality the gateway resolved
for the candidate (`locality`, or the row's `deploymentKind`). A `local` candidate, including a
tenant's self-hosted endpoint, gets raw PHI; anything else, an absent or unknown locality
included, is cloud and is pseudonymized.
"""

from __future__ import annotations

import uuid
from typing import Any
from unittest.mock import AsyncMock

import pytest
from temporalio.contrib.pydantic import pydantic_data_converter
from temporalio.testing import WorkflowEnvironment
from temporalio.worker import Worker

from harness.core import llm_egress
from harness.core.llm_egress import candidate_locality
from harness.temporal.interpreter.models import NodeActivityInput
from harness.temporal.interpreter.nodes import consultation_verify as verify
from harness.temporal.models import (
    ApprovalSignal,
    HarnessDocWorkflowInput,
    HarnessPolicy,
)
from harness.temporal.workflows import HarnessDocWorkflow
from harness.tests.unit.temporal._harness_stubs import (
    StubConfig,
    StubRecorder,
    make_stub_activities,
)

TENANT = "11111111-1111-1111-1111-111111111111"


class TestNoHardcodedTransportList:
    def test_the_transport_list_and_its_predicate_are_gone(self) -> None:
        assert not hasattr(llm_egress, "LOCAL_DIRECT_TRANSPORTS")
        assert not hasattr(llm_egress, "is_local_direct_transport")


class TestCandidateLocality:
    @pytest.mark.parametrize(
        ("locality", "kind", "expected"),
        [
            # The gateway's explicit candidate locality.
            ("local", None, "local"),
            ("cloud", None, "cloud"),
            ("LOCAL", None, "local"),
            # Or the row's deployment kind.
            (None, "SELF_HOSTED", "local"),
            (None, "CLOUD", "cloud"),
            (None, "BYOK", "cloud"),
            # Agreement.
            ("local", "SELF_HOSTED", "local"),
            # Disagreement fails closed.
            ("local", "CLOUD", "cloud"),
            ("cloud", "SELF_HOSTED", "cloud"),
            # Nothing known: no answer (callers treat it as cloud).
            (None, None, None),
            ("somewhere", "SOMETHING_NEW", None),
            ("", "", None),
        ],
    )
    def test_locality_comes_from_the_candidate_only(
        self, locality: Any, kind: Any, expected: str | None
    ) -> None:
        assert candidate_locality(locality, kind) == expected


class TestPolicyCarriesTheJudgeLocality:
    def test_a_self_hosted_judge_is_local(self) -> None:
        policy = HarnessPolicy.from_api(
            {
                "judgeProvider": "openai_compat",
                "judgeModel": "m",
                "judgeDeploymentKind": "SELF_HOSTED",
            }
        )
        assert policy.judge_locality == "local"

    def test_an_explicit_judge_locality_is_read(self) -> None:
        policy = HarnessPolicy.from_api(
            {"judgeProvider": "openai-compatible", "judgeModel": "m", "judgeLocality": "local"}
        )
        assert policy.judge_locality == "local"

    def test_an_engine_name_alone_carries_no_locality(self) -> None:
        """The provider name never decides: absent ⇒ None ⇒ the screen treats it as cloud."""
        policy = HarnessPolicy.from_api({"judgeProvider": "openai_compat", "judgeModel": "m"})
        assert policy.judge_locality is None


class TestTheVerifyNodeThreadsTheJudgeLocality:
    @pytest.mark.asyncio
    async def test_the_policy_judge_locality_reaches_the_inferential_input(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        raw = {
            "judgeProvider": "openai_compat",
            "judgeModel": "m",
            "judgeDeploymentKind": "SELF_HOSTED",
        }
        monkeypatch.setattr(verify, "get_settings", lambda: object())
        monkeypatch.setattr(
            verify,
            "_api_client",
            lambda _s: type("A", (), {"get_policy": AsyncMock(return_value=raw)})(),
        )
        seen: list[Any] = []

        async def _run(payload: Any) -> Any:
            seen.append(payload)
            return type(
                "R",
                (),
                {
                    "results": [],
                    "guardrail_decisions": {},
                    "rag_triad_score": 1.0,
                    "degraded": False,
                },
            )()

        monkeypatch.setattr(verify, "run_inferential_sensors", _run)
        await verify.interpreter_consultation_inferential_sensors(
            NodeActivityInput(
                node_id="n-1",
                node_type="consultation.inferentialSensors",
                config={},
                tenant_id=TENANT,
                sandbox=False,
                bound_inputs={"in": {"text": "note"}},
                run_payload={"consultationId": "c-1"},
            )
        )
        assert [payload.judge_locality for payload in seen] == ["local"]


@pytest.mark.asyncio
async def test_the_workflow_threads_the_policy_judge_locality_to_every_inferential_pass() -> None:
    recorder = StubRecorder()
    config = StubConfig(
        verdicts=["PASS"],
        policy=HarnessPolicy(
            judge_provider="openai_compat", judge_model="m", judge_locality="local"
        ),
    )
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
                    tenant_id=TENANT,
                    user_id="u-1",
                    job_id="job-1",
                    context_item_id="ctx-1",
                    transcript_text="Doctor: any chest pain? Patient: no.",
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

    assert recorder.inferential_inputs, "the inferential pass must have run"
    assert {payload.judge_locality for payload in recorder.inferential_inputs} == {"local"}
