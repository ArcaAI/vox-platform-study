"""TASK-1079 G2 — a warning / unverified notice id names its FINDINGS, not just its target.

G1 made a non-block notice run-agnostic so a regenerate re-raising the identical warning keeps the
id (no doubled banner). Two reviewers found what that cost:

* (B) a DIFFERENT finding on the same target (another check, another PII label) hashed to the same
  id and inherited the earlier notice's ACKNOWLEDGED status — a new warning nobody saw;
* (A) the stored row kept the first run's ``runId``; once that run is superseded the gateway hides
  the row as a superseded-run warning even though the current run raised it again. That half is
  fixed at the gateway (`GuardrailNoticeRepository.upsertByDedupeKey` re-stamps the run).

Here: the key of a non-block notice carries ``:f:{digest}`` — a sha256 prefix over the sorted
``checkId|category|labels`` of its checks (fixed vocabularies, never content). The same finding
re-raised by another run keeps its id; any other finding is a new notice. A BLOCK is unchanged.
"""

from __future__ import annotations

from typing import Any

from guardrail.services.notices import (
    GuardrailCorrelation,
    build_notices,
    notice_dedupe_key,
    notice_findings_digest,
    notice_id_for,
)
from guardrail.services.screening import CheckOutcome, GuardrailDecision

TENANT = "11111111-1111-1111-1111-111111111111"
CONSULTATION = "01927f6e-0000-7000-8000-000000000001"
ITEM = "01927f6e-1111-7000-8000-000000000010"
RUN1 = GuardrailCorrelation(
    request_id="r1", consultation_id=CONSULTATION, run_id="run-1", node_id="n_final"
)
RUN2 = GuardrailCorrelation(
    request_id="r2", consultation_id=CONSULTATION, run_id="run-2", node_id="n_final"
)


def _check(name: str, taken: str, *, category: str = "", labels: tuple[str, ...] = ()) -> Any:
    refs = ((ITEM, 2),)
    return CheckOutcome(
        name=name,
        outcome="flag" if taken != "unverified" else "undetermined",
        fail_mode="closed",
        model="m",
        verdict="flag" if taken != "unverified" else None,
        action="block" if taken == "block" else "warn",
        action_taken=taken,
        category=category or None,
        labels=labels,
        region_keys=("response",),
        flagged_regions=("response",),
        items=refs,
        flagged_items=refs if taken != "unverified" else (),
    )


def _notice(correlation: GuardrailCorrelation, *checks: Any) -> dict[str, Any]:
    taken = checks[0].action_taken
    decision = GuardrailDecision(
        tenant_id=TENANT,
        direction="outbound",
        decision="block" if taken == "block" else "allow",
        checks=list(checks),
        guardrail_decision=taken,
        policy_version="pv-1",
    )
    (notice,) = build_notices(
        decision, tenant_id=TENANT, correlation=correlation, policy_version="pv-1", occurred_at="t"
    )
    return notice


def _leak(*labels: str, taken: str = "warn") -> Any:
    return _check("pii_leak", taken, category=labels[0], labels=labels)


def test_the_identical_warning_re_raised_by_a_regenerate_keeps_its_id() -> None:
    first = _notice(RUN1, _leak("full_name"))
    again = _notice(RUN2, _leak("full_name"))
    assert first["noticeId"] == again["noticeId"]


def test_a_different_pii_label_on_the_same_target_is_a_new_notice() -> None:
    first = _notice(RUN1, _leak("full_name"))
    other = _notice(RUN2, _leak("phone_number"))
    assert first["noticeId"] != other["noticeId"]


def test_an_added_label_is_a_new_notice() -> None:
    first = _notice(RUN1, _leak("full_name"))
    wider = _notice(RUN2, _leak("full_name", "date_of_birth"))
    assert first["noticeId"] != wider["noticeId"]


def test_a_different_check_on_the_same_target_is_a_new_notice() -> None:
    toxic = _check("output_toxicity", "warn", category="toxic", labels=("toxic",))
    assert _notice(RUN1, _leak("full_name"))["noticeId"] != _notice(RUN2, toxic)["noticeId"]


def test_label_order_does_not_change_the_id() -> None:
    one = _notice(RUN1, _leak("full_name", "date_of_birth"))
    swapped = _check(
        "pii_leak", "warn", category="full_name", labels=("date_of_birth", "full_name")
    )
    assert one["noticeId"] == _notice(RUN2, swapped)["noticeId"]


def test_the_warning_key_carries_the_findings_digest_and_no_run() -> None:
    check = _leak("full_name")
    digest = notice_findings_digest([check])
    assert len(digest) == 16 and "full_name" not in digest
    key = notice_dedupe_key(
        consultation_id=CONSULTATION,
        request_id="r1",
        direction="outbound",
        notice_type="guardrail.warning",
        target=ITEM,
        policy_version="pv-1",
        findings=digest,
    )
    assert key == f"{CONSULTATION}:outbound:guardrail.warning:{ITEM}:pv-1:f:{digest}"
    assert _notice(RUN1, check)["noticeId"] == notice_id_for(TENANT, key)


def test_an_unverified_notice_names_its_checks() -> None:
    one = _notice(RUN1, _check("pii_leak", "unverified"))
    two = _notice(RUN2, _check("pii_leak", "unverified"), _check("output_toxicity", "unverified"))
    again = _notice(RUN2, _check("pii_leak", "unverified"))
    assert one["noticeId"] == again["noticeId"]
    assert one["noticeId"] != two["noticeId"]


def test_a_block_key_is_unchanged() -> None:
    notice = _notice(RUN1, _leak("full_name", taken="block"))
    assert notice["noticeId"] == notice_id_for(
        TENANT, f"{CONSULTATION}:outbound:guardrail.blocked:{ITEM}:pv-1:run:run-1:n_final"
    )
