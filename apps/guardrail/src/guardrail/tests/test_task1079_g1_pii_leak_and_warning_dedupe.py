"""TASK-1079 G1 — a `pii_leak` warning is not a false positive, and a regenerate does not double it.

Round-8 e2e: one `pii_leak / full_name` warning on an ordinary final note, and after a
regenerate the banner count doubled.

* Detection: a flagged fragment is "in the source" when its normalised form (case, accents,
  spacing, hyphens, punctuation folded) occurs in the normalised source, or when EVERY token of
  the fragment occurs as a token of the source (ASR spacing variants of a drug brand, a name
  written "Dr. A B" in the note and "A B" in the transcript). A fragment with a token the source
  never contained is still a leak.
* Dedupe: a WARNING / UNVERIFIED notice does not hold a run, so it keeps the run-agnostic key:
  the regenerate's run re-raises the same id (idempotent, an acknowledged one stays acknowledged).
  A BLOCK keeps its run scope (TASK-1072).
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pytest

from guardrail.services.notices import (
    GuardrailCorrelation,
    build_notices,
    notice_findings_digest,
    notice_id_for,
)
from guardrail.services.screening import CheckOutcome, GuardrailDecision, Screener

TENANT = "11111111-1111-1111-1111-111111111111"


class _Analyzer:
    def __init__(self, fragments: list[tuple[str, str]]) -> None:
        self.fragments = fragments

    async def classify_tasks(self, task_names: Any, text: str) -> dict[str, Any]:
        return dict.fromkeys(task_names, "benign")

    async def extract_pii_entities(self, text: str) -> list[Any]:
        out = []
        for label, fragment in self.fragments:
            start = text.index(fragment)
            out.append(
                SimpleNamespace(label=label, start=start, end=start + len(fragment), score=0.9)
            )
        return out

    def model_for(self, check: str) -> str:
        return "pii-model"


async def _leak(note: str, fragment: str, source: str) -> Any:
    screener = Screener(analyzer=_Analyzer([("full_name", fragment)]), tenant_id=TENANT)
    decision = await screener.screen_outbound(note, source_context=source)
    return next(c for c in decision.checks if c.name == "pii_leak")


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("note", "fragment", "source"),
    [
        # drug brand: ASR split / hyphenated it, the note spells it as one word
        ("Started NEBICARD 5 mg.", "NEBICARD", "doctor started Nebi Card five milligram"),
        ("Started NEBI-CARD.", "NEBI-CARD", "started nebicard"),
        # name order / title / punctuation
        ("Seen by Dr. Anna Joseph.", "Anna Joseph", "this is doctor Joseph, Anna speaking"),
        # accents
        ("Patient José Alvarez.", "José Alvarez", "patient jose alvarez"),
    ],
)
async def test_a_spelling_variant_of_a_source_value_is_not_a_leak(
    note: str, fragment: str, source: str
) -> None:
    assert (await _leak(note, fragment, source)).verdict != "flag"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("note", "fragment", "source"),
    [
        ("Seen by Dr. Anna Mathew.", "Anna Mathew", "this is doctor Anna speaking"),
        ("Patient Rahul Menon.", "Rahul Menon", "patient has a cough"),
    ],
)
async def test_a_token_the_source_never_contained_is_still_a_leak(
    note: str, fragment: str, source: str
) -> None:
    assert (await _leak(note, fragment, source)).verdict == "flag"


# ── warning dedupe across a regenerate ──────────────────────────────────────

CONSULTATION = "01927f6e-0000-7000-8000-000000000001"
ITEM = "01927f6e-1111-7000-8000-000000000010"
RUN1 = GuardrailCorrelation(
    request_id="r1", consultation_id=CONSULTATION, run_id="run-1", node_id="n_final"
)
RUN2 = GuardrailCorrelation(
    request_id="r2", consultation_id=CONSULTATION, run_id="run-2", node_id="n_final"
)


def _check(taken: str) -> CheckOutcome:
    refs = ((ITEM, 2),)
    return CheckOutcome(
        name="pii_leak",
        outcome="flag",
        fail_mode="closed",
        model="m",
        verdict="flag",
        action="block" if taken == "block" else "warn",
        action_taken=taken,
        category="full_name",
        labels=("full_name",),
        region_keys=("response",),
        flagged_regions=("response",),
        items=refs,
        flagged_items=refs,
    )


def _notice(taken: str, correlation: GuardrailCorrelation) -> dict[str, Any]:
    check = _check(taken)
    decision = GuardrailDecision(
        tenant_id=TENANT,
        direction="outbound",
        decision="block" if taken == "block" else "allow",
        checks=[check],
        guardrail_decision="block" if taken == "block" else "warn",
        policy_version="pv-1",
    )
    (notice,) = build_notices(
        decision, tenant_id=TENANT, correlation=correlation, policy_version="pv-1", occurred_at="t"
    )
    return notice


def test_a_regenerate_raises_the_same_warning_notice() -> None:
    first, again = _notice("warn", RUN1), _notice("warn", RUN2)
    assert first["noticeId"] == again["noticeId"]
    # TASK-1079 G2: the run-agnostic key now names its findings (`:f:{digest}`) — the identical
    # finding still keeps one id across a regenerate; another finding is another notice.
    digest = notice_findings_digest([_check("warn")])
    assert first["noticeId"] == notice_id_for(
        TENANT, f"{CONSULTATION}:outbound:guardrail.warning:{ITEM}:pv-1:f:{digest}"
    )


def test_a_block_keeps_its_run_scope() -> None:
    assert _notice("block", RUN1)["noticeId"] != _notice("block", RUN2)["noticeId"]
