"""TASK-1072 — a block inside a workflow run raises its OWN notice, carrying the run.

The live e2e: a live-summary tick (no run) blocked an item set and raised notice X; the clinician
resolved it. The final-note run then blocked the SAME items under the same policy, so the
run-agnostic dedupe key hashed to X again — the gateway's idempotent write saw a known (resolved)
id and entered no hold, and the run parked for 24 h on a notice nobody could resume.

* a correlation that carries a run appends ``:run:{runId}:{nodeId}`` to the dedupe key, so each
  blocked run step has its own notice id (and its notice carries ``runId``);
* a correlation without a run keeps the TASK-1050 key byte for byte (live-summary re-screens
  still fold into one notice);
* `X-Hope-Guardrail-Override` still matches across a SUPERSEDE: a run re-screening under another
  run id honours the notice the PREVIOUS run raised, keyed by the verified row's own run / node;
  a pre-TASK-1072 row (stored under the run-agnostic key) still matches too.
"""

from __future__ import annotations

from typing import Any

from guardrail.services.notices import (
    GuardrailCorrelation,
    apply_guardrail_override,
    build_notices,
    notice_dedupe_key,
    notice_id_for,
)
from guardrail.services.screening import CheckOutcome, GuardrailDecision

TENANT = "50000000-0000-0000-0000-000000000000"
CONSULTATION = "01927f6e-0000-7000-8000-000000000001"
ITEM = "01927f6e-1111-7000-8000-000000000010"
RUN = "01927f6e-2222-7000-8000-000000000001"
RUN2 = "01927f6e-2222-7000-8000-000000000002"
LIVE = GuardrailCorrelation(request_id="req-live", consultation_id=CONSULTATION)
FINAL = GuardrailCorrelation(
    request_id="req-final", consultation_id=CONSULTATION, run_id=RUN, node_id="n_finalize"
)
SUPERSEDED = GuardrailCorrelation(
    request_id="req-again", consultation_id=CONSULTATION, run_id=RUN2, node_id="n_finalize"
)


def _decision() -> GuardrailDecision:
    refs = ((ITEM, 2),)
    check = CheckOutcome(
        name="prompt_safety",
        outcome="flag",
        fail_mode="closed",
        model="m",
        verdict="flag",
        action="block",
        action_taken="block",
        category="unsafe",
        region_keys=("transcript",),
        flagged_regions=("transcript",),
        items=refs,
        flagged_items=refs,
    )
    return GuardrailDecision(
        tenant_id=TENANT,
        direction="inbound",
        decision="block",
        checks=[check],
        guardrail_decision="block",
        policy_version="pv-1",
    )


def _notice(correlation: GuardrailCorrelation) -> dict[str, Any]:
    (notice,) = build_notices(
        _decision(),
        tenant_id=TENANT,
        correlation=correlation,
        policy_version="pv-1",
        occurred_at="t",
    )
    return notice


def test_the_run_scope_is_appended_to_the_key() -> None:
    base = notice_dedupe_key(
        consultation_id=CONSULTATION,
        request_id="r",
        direction="inbound",
        notice_type="guardrail.blocked",
        target=ITEM,
        policy_version="pv-1",
    )
    assert base == f"{CONSULTATION}:inbound:guardrail.blocked:{ITEM}:pv-1"
    scoped = notice_dedupe_key(
        consultation_id=CONSULTATION,
        request_id="r",
        direction="inbound",
        notice_type="guardrail.blocked",
        target=ITEM,
        policy_version="pv-1",
        run_id=RUN,
        node_id="n_finalize",
    )
    assert scoped == f"{base}:run:{RUN}:n_finalize"


def test_a_run_block_never_reuses_the_live_summary_notice() -> None:
    live = _notice(LIVE)
    final = _notice(FINAL)
    assert live["noticeId"] != final["noticeId"]
    assert "runId" not in live
    assert final["runId"] == RUN and final["nodeId"] == "n_finalize"
    assert final["noticeId"] == notice_id_for(
        TENANT, f"{CONSULTATION}:inbound:guardrail.blocked:{ITEM}:pv-1:run:{RUN}:n_finalize"
    )


def test_the_same_run_step_re_screened_keeps_its_id() -> None:
    again = GuardrailCorrelation(
        request_id="req-retry", consultation_id=CONSULTATION, run_id=RUN, node_id="n_finalize"
    )
    assert _notice(FINAL)["noticeId"] == _notice(again)["noticeId"]


def test_a_live_tick_keeps_the_task1050_id() -> None:
    assert _notice(LIVE)["noticeId"] == notice_id_for(
        TENANT, f"{CONSULTATION}:inbound:guardrail.blocked:{ITEM}:pv-1"
    )


def test_the_override_matches_in_the_same_run() -> None:
    notice = _notice(FINAL)
    out = apply_guardrail_override(
        _decision(), correlation=FINAL, dedupe_key=notice["noticeId"], notice_id=notice["noticeId"]
    )
    assert out.checks[0].action_taken == "warn"


def test_the_override_matches_across_a_supersede_by_the_rows_own_run() -> None:
    notice = _notice(FINAL)
    out = apply_guardrail_override(
        _decision(),
        correlation=SUPERSEDED,
        dedupe_key=notice["noticeId"],
        notice_id=notice["noticeId"],
        notice_run_id=RUN,
        notice_node_id="n_finalize",
    )
    assert out.checks[0].action_taken == "warn"


def test_a_pre_task1072_row_still_matches_a_run_screen() -> None:
    legacy = _notice(LIVE)  # stored under the run-agnostic key
    out = apply_guardrail_override(
        _decision(),
        correlation=SUPERSEDED,
        dedupe_key=legacy["noticeId"],
        notice_id=legacy["noticeId"],
        notice_run_id=RUN,
        notice_node_id="n_finalize",
    )
    assert out.checks[0].action_taken == "warn"


def test_another_runs_notice_without_its_scope_moves_nothing() -> None:
    notice = _notice(FINAL)
    decision = _decision()
    out = apply_guardrail_override(
        decision,
        correlation=SUPERSEDED,
        dedupe_key=notice["noticeId"],
        notice_id=notice["noticeId"],
    )
    assert out is decision


# ── the verification carries the row's run scope, and the route uses it ───────

from datetime import UTC, datetime, timedelta  # noqa: E402
from types import SimpleNamespace  # noqa: E402

import pytest  # noqa: E402

from guardrail.core.availability import GuardrailAvailability  # noqa: E402
from guardrail.core.tenant_config import TenantConfigResolver  # noqa: E402
from guardrail.services.screening import Screener  # noqa: E402

NOW = datetime(2026, 10, 18, 12, 0, tzinfo=UTC)


def _resolver(row: Any) -> TenantConfigResolver:
    class _Session:
        async def __aenter__(self) -> Any:
            return self

        async def __aexit__(self, *_: Any) -> None:
            return None

        async def execute(self, _statement: Any) -> Any:
            return SimpleNamespace(first=lambda: row)

    return TenantConfigResolver(session_factory=_Session, cache_ttl_s=60)


@pytest.mark.asyncio
async def test_the_verdict_carries_the_rows_run_and_node() -> None:
    notice_id = _notice(FINAL)["noticeId"]
    row = SimpleNamespace(
        id=notice_id,
        tenant_id=TENANT,
        status="RESOLVED",
        resolution="acknowledged",
        dedupe_key=notice_id,
        run_id=RUN,
        node_id="n_finalize",
        created_at=NOW - timedelta(minutes=10),
        resolved_at=NOW - timedelta(minutes=1),
    )
    verdict = await _resolver(row).verify_guardrail_override(TENANT, notice_id, now=NOW)
    assert verdict.ok
    assert (verdict.run_id, verdict.node_id) == (RUN, "n_finalize")


class _Analyzer:
    async def classify_tasks(self, task_names: Any, text: str) -> dict[str, Any]:
        return {t: ["unsafe" if t == "prompt_safety" else "benign"] for t in task_names}

    async def extract_pii_entities(self, text: str) -> list[Any]:
        return []

    def model_for(self, check: str) -> str:
        return "m"


@pytest.mark.asyncio
async def test_a_superseding_run_honours_its_predecessors_notice(monkeypatch: Any) -> None:
    import guardrail.api.endpoints.screen as screen_mod
    from guardrail.api.endpoints.screen import InboundScreenRequest, screen_inbound

    availability = GuardrailAvailability.from_tiers(
        system_blob={"checks": {"prompt_safety": {"enabled": True, "action": "block"}}},
        tenant_blob=None,
        source_tenant_id=TENANT,
    )

    async def _build(app_state: Any, tenant_id: str, **_: Any) -> Screener:
        return Screener(
            analyzer=_Analyzer(),
            tenant_id=tenant_id,
            policy_version="pv-1",
            availability=availability,
        )

    monkeypatch.setattr(screen_mod, "build_screener", _build)
    # The notice the FIRST run (RUN) raised for item-1 at n_finalize.
    first_key = f"c-1:inbound:guardrail.blocked:item-1:pv-1:run:{RUN}:n_finalize"
    first_id = notice_id_for(TENANT, first_key)

    class _Resolver:
        async def verify_guardrail_override(self, tenant_id: str, notice_id: str, **_: Any) -> Any:
            return SimpleNamespace(
                ok=True, reason="", dedupe_key=first_id, run_id=RUN, node_id="n_finalize"
            )

    class _Outbox:
        async def append(self, record: dict[str, Any]) -> bool:
            return True

    request = SimpleNamespace(
        app=SimpleNamespace(
            state=SimpleNamespace(
                admission_gates={}, evaluation_outbox=_Outbox(), tenant_config_resolver=_Resolver()
            )
        ),
        headers={
            "X-Tenant-Id": TENANT,
            "X-Hope-Consultation-Id": "c-1",
            # The superseding run: another run id, same node.
            "X-Hope-Run-Id": RUN2,
            "X-Hope-Node-Id": "n_finalize",
            "X-Hope-Guardrail-Override": first_id,
        },
    )
    body = InboundScreenRequest(
        regions=[
            {
                "key": "transcript",
                "text": "x",
                "trust": "instruction",
                "items": [{"itemId": "item-1", "itemVersion": 2}],
            }
        ]
    )
    response = await screen_inbound(body, request)  # type: ignore[arg-type]
    assert response.decision == "allow"
    check = next(c for c in response.checks if c["name"] == "prompt_safety")
    assert check["actionTaken"] == "warn"


# ── a gateway-derived run-scoped notice (``_metadata.pausedOnNoticeId``) ──────
#
# The gateway derives one when a run's block lands on a stored notice that cannot hold it (a guardrail
# build without the run scope; a paused run re-blocking its own step after a resolution). The run is
# parked on the ORIGINAL id, so the paused re-run sends that id; a superseding run sends the derived
# one. Either way the override must reach the checks of the original finding.

PARKED = notice_id_for(TENANT, f"c-1:inbound:guardrail.blocked:item-1:pv-1:run:{RUN}:n_finalize")
DERIVED = "01927f6e-7777-8000-8000-0000000000dd"


def _row(**kw: Any) -> Any:
    base = {
        "id": PARKED,
        "tenant_id": TENANT,
        "status": "RESOLVED",
        "resolution": "acknowledged",
        "dedupe_key": PARKED,
        "run_id": RUN,
        "node_id": "n_finalize",
        "meta_data": None,
        "created_at": NOW - timedelta(minutes=10),
        "resolved_at": NOW - timedelta(minutes=1),
    }
    base.update(kw)
    return SimpleNamespace(**base)


def _sequenced(*rows: Any) -> TenantConfigResolver:
    answers = list(rows)

    class _Session:
        async def __aenter__(self) -> Any:
            return self

        async def __aexit__(self, *_: Any) -> None:
            return None

        async def execute(self, _statement: Any) -> Any:
            row = answers.pop(0) if answers else None
            return SimpleNamespace(first=lambda: row)

    return TenantConfigResolver(session_factory=_Session, cache_ttl_s=60)


@pytest.mark.asyncio
async def test_a_derived_notice_verifies_under_the_id_its_run_is_parked_on() -> None:
    derived = _row(id=DERIVED, dedupe_key=DERIVED, meta_data={"pausedOnNoticeId": PARKED})
    verdict = await _sequenced(derived).verify_guardrail_override(TENANT, DERIVED, now=NOW)
    assert verdict.ok
    assert verdict.dedupe_key == PARKED
    assert (verdict.run_id, verdict.node_id) == (RUN, "n_finalize")


@pytest.mark.asyncio
async def test_the_parked_id_verifies_through_its_resolved_derived_successor() -> None:
    # The parked notice itself was resolved otherwise (item_edited) before the run re-blocked; the
    # clinician then acknowledged the derived notice the gateway raised for the re-block.
    parked = _row(resolution="item_edited")
    successor = _row(id=DERIVED, dedupe_key=DERIVED, meta_data={"pausedOnNoticeId": PARKED})
    verdict = await _sequenced(parked, successor).verify_guardrail_override(TENANT, PARKED, now=NOW)
    assert verdict.ok
    assert verdict.dedupe_key == PARKED


@pytest.mark.asyncio
async def test_no_acknowledged_successor_keeps_the_refusal() -> None:
    parked = _row(status="OPEN", resolution=None)
    verdict = await _sequenced(parked, None).verify_guardrail_override(TENANT, PARKED, now=NOW)
    assert not verdict.ok
    assert verdict.reason == "not_resolved"
