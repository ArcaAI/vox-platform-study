"""RED-first tests for the interpreter's platform caps module (Task 4).

Caps are a defense-in-depth re-clamp (see
compiledConfig already carries clamped values from the TypeScript compiler; this module clamps
again, independently, tighten-only, with no I/O (pure module constants, no GlobalSetting read).
"""

from __future__ import annotations

from harness.temporal.interpreter import caps


class TestClampTimeout:
    def test_below_cap_passes_through(self):
        assert caps.clamp_timeout(30) == 30

    def test_above_cap_is_clamped(self):
        assert caps.clamp_timeout(900) < 10_000
        assert caps.clamp_timeout(10_000) == caps.MAX_NODE_TIMEOUT_SECONDS

    def test_never_widens(self):
        # tighten-only: clamping the platform max itself is a no-op, never an increase.
        assert caps.clamp_timeout(caps.MAX_NODE_TIMEOUT_SECONDS) == caps.MAX_NODE_TIMEOUT_SECONDS


class TestGovernedNodeBudget:
    """TASK-1068 C1 — the governed finalizer node budget is 3600 s so the note-plan retry-once
    on a call timeout can always run; the platform ceiling must accept it without clipping."""

    def test_platform_ceiling_accepts_the_seeded_3600s_node_budget(self):
        assert caps.clamp_timeout(3600) == 3600

    def test_ceiling_is_tighten_only_above_3600(self):
        assert caps.clamp_timeout(10_000) == caps.MAX_NODE_TIMEOUT_SECONDS == 3600

    def test_node_ceiling_does_not_exceed_the_run_budget(self):
        assert caps.MAX_NODE_TIMEOUT_SECONDS <= caps.MAX_TOTAL_SECONDS

    def test_run_budget_is_5400s_and_tighten_only(self):
        # TASK-1068: node(3600) < run(5400); the backstop adds the grace on top of the run budget.
        assert caps.MAX_TOTAL_SECONDS == 5400
        assert caps.run_budget_seconds(5400) == 5400
        assert caps.run_budget_seconds(99_999) == 5400
        assert caps.run_budget_seconds(3600) == 3600


class TestClampAttempts:
    def test_below_cap_passes_through(self):
        assert caps.clamp_attempts(2) == 2

    def test_above_cap_is_clamped(self):
        assert caps.clamp_attempts(999) == caps.MAX_NODE_ATTEMPTS


class TestStructuralBounds:
    def test_constants_are_positive(self):
        assert caps.MAX_STAGES > 0
        assert caps.MAX_NODES_PER_STAGE > 0
        assert caps.MAX_TOTAL_NODES > 0
        assert caps.MAX_TOTAL_SECONDS > 0

    def test_total_nodes_is_a_tighter_bound_than_the_stage_product(self):
        # A config filling every stage to the per-stage cap must still be rejected by
        # MAX_TOTAL_NODES alone if it tries to also max out MAX_STAGES (execution-semantics.md
        # "a tighter, independent ceiling so the two bounds are not redundant").
        assert caps.MAX_TOTAL_NODES < caps.MAX_STAGES * caps.MAX_NODES_PER_STAGE
