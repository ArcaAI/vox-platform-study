"""TASK-1094 M8 — an activity that RAISES on a REQUIRED node (`onError: 'fail'`) fails the run.

The e2e (TASK-1093) met a Workflow Studio test run whose agent step raised an opaque internal
error and still ended "Completed (degraded)": the walk promoted a raised activity to FAILED only
for a code-critical node type (`spec.critical`), so the author-declared `onError` the compiler
carries on every node was ignored and the run reported success-with-a-flag. The execution-semantics
contract is the other way round — "FAILED: activity raised, onError == 'fail'" — and an optional
node (`onError: 'degrade'`) keeps degrading and letting its siblings finish.

Same harness as `test_interpreter_semantics.py` (time-skipping Temporal env, real interpreter
activities; the seed `noop` activity raises on demand via `config["raise_error"]`).
"""

from __future__ import annotations

import pytest

from harness.tests.unit.temporal.interpreter.test_interpreter_semantics import (
    _body,
    _node,
    _run,
)

pytestmark = pytest.mark.usefixtures("interpreter_scaffolding")


def _stage(index: int, *nodes: dict) -> dict:
    return {"stageIndex": index, "nodes": list(nodes)}


class TestRequiredNodeFailsTheRun:
    @pytest.mark.asyncio
    async def test_a_raised_activity_on_a_required_node_fails_the_run_with_the_real_cause(self):
        body = _body(
            [
                _stage(
                    0,
                    _node(
                        "agent",
                        "noop",
                        activity="interpreter.noop",
                        config={"raise_error": True},
                        onError="fail",
                    ),
                )
            ]
        )

        result = await _run(body)

        agent = result.stages[0].nodes[0]
        assert agent.status == "FAILED"
        # The real error reaches the node record (and so the run's `error.detail`), not a bare code.
        assert agent.reason == (
            "activity_error: RuntimeError: interpreter.noop: simulated failure for node agent"
        )
        assert result.status == "FAILED"

    @pytest.mark.asyncio
    async def test_a_required_failure_stops_the_walk_before_the_next_stage(self):
        body = _body(
            [
                _stage(
                    0,
                    _node(
                        "agent",
                        "noop",
                        activity="interpreter.noop",
                        config={"raise_error": True},
                        onError="fail",
                    ),
                ),
                _stage(1, _node("never", "noop", activity="interpreter.noop")),
            ]
        )

        result = await _run(body)

        assert result.status == "FAILED"
        assert len(result.stages) == 1

    @pytest.mark.asyncio
    async def test_an_optional_node_still_degrades_and_the_run_completes_degraded(self):
        body = _body(
            [
                _stage(
                    0,
                    _node(
                        "optional",
                        "noop",
                        activity="interpreter.noop",
                        config={"raise_error": True},
                        onError="degrade",
                    ),
                    _node("ok", "noop", activity="interpreter.noop"),
                )
            ]
        )

        result = await _run(body)

        by_id = {n.node_id: n for n in result.stages[0].nodes}
        assert by_id["optional"].status == "DEGRADED"
        assert by_id["ok"].status == "SUCCEEDED"
        assert result.status == "DEGRADED"
