"""TASK-1092 wave-4 lane A — round 19 (``r19_fixture_task1092``): D5, F1, F3, F13, N5, D9.

Every fixture text is the run's own (v1 at stream seq ~515, the whole regenerate v2 at ~523, the
signed note at ~579). Round 19 ran with NO fact ledger (the guardrail judge was down after Stop; the
gateway stored every version ``coverageStatus=unchecked``), so every check below must hold on the
verbatim transcripts alone. The document templates are owner-frozen. No model is called.

D5  — the whole regenerate wrote "Metformin increased to 1000mg twice daily for blood pressure
      control [S64 E2]" (S64: "Because the sugars are high …"); v1 was right, no gap was raised.
F1  — v2 / signed: "Current medications: Metformin 500 mg BD and Atorvastatin 10 mg HS (at night)
      [S19 E1, S74 E2]" although S64 raised metformin to 1000 mg this visit.
F3  — "Earlier record (2026-06-20): Atorvastatin 10 mg at night continued." although S68 E2 says
      "Continue the aspirin and the atorvastatin as before".
F13 — v2 Treatment History: "History of hypertension was noted, and the patient stopped taking
      amlodipine 5 mg once daily in 2026." unlabelled (the 2025-11-14 case sheet's).
N5  — v2: encounter-1 content "… lasting maybe five minutes and going away when sitting down [S53 E2,
      S9 E1]" (S53 does not state it); v1: an uncited encounter-1 sentence before its label.
D9  — a false "… stated from the earlier records: episode" gap (v1's "brief episode" cites today's
      S55), and a leaked "Review of previous plan:" lead in v2.
"""

from __future__ import annotations

import re
from typing import Any

import pytest

from harness.services.note_plan import regen_sampling
from harness.services.note_plan.coverage import check_coverage
from harness.services.note_plan.executor import NoteCallRequest, NoteCallResult, execute_plan
from harness.services.note_plan.indications import guard_indications
from harness.services.note_plan.postpass import postprocess_note
from harness.services.note_plan.regen_guard import REGRESSION_PHRASE, regression_gaps
from harness.services.note_plan.stale_doses import mark_stale_doses, stale_dose_details
from harness.tests.unit.note_plan import r19_fixture_task1092 as r19

METFORMIN_FOR_BP = re.compile(r"metformin[^.;\[]*(?:\[[^\]]*\])?[^.;]*blood pressure", re.I)
STALE = "as current; this visit changed it to"


@pytest.fixture(autouse=True)
def _guard_unset(monkeypatch: pytest.MonkeyPatch) -> None:
    async def _setting(_key: str) -> Any:
        return None

    monkeypatch.setattr(regen_sampling, "_platform_setting", _setting)


class _Same:
    def __init__(self, answer: str) -> None:
        self.answer = answer

    async def __call__(self, request: NoteCallRequest) -> NoteCallResult:
        return NoteCallResult(content=self.answer)


async def _regenerated() -> Any:
    return await execute_plan(
        r19.plan(),
        system=None,
        user_prefix="P",
        generate=_Same(r19.answer(r19.V2)),
        previous_sections=r19.V1,
    )


def _section(note: str, title: str) -> str:
    m = re.search(rf"^## {re.escape(title)}\n(?P<body>.*?)(?=^## |\Z)", note, re.S | re.M)
    assert m is not None, title
    return m.group("body").strip()


def _post(sections: dict[str, str]) -> dict[str, str]:
    return postprocess_note(r19.plan(), sections, list(sections)).sections


# --- D5 — a regenerate never gives metformin amlodipine's indication -----------------------------


def test_d5_without_a_ledger_the_guard_still_knows_the_drugs() -> None:
    out = guard_indications(r19.plan(), {r19.PLAN_KEY: r19.V2_PLAN}, [r19.PLAN_KEY])
    assert r19.PLAN_KEY in out, "the indication guard did nothing"
    assert not METFORMIN_FOR_BP.search(out[r19.PLAN_KEY]), out[r19.PLAN_KEY]
    assert "Amlodipine 5mg once daily started for blood pressure [S65 E2]" in out[r19.PLAN_KEY]


def test_d5_the_previous_versions_own_indication_is_written_back() -> None:
    out = guard_indications(
        r19.plan(), {r19.PLAN_KEY: r19.V2_PLAN}, [r19.PLAN_KEY], previous=r19.V1
    )
    assert out[r19.PLAN_KEY].startswith(
        "Metformin increased to 1000mg twice daily due to high sugars [S64 E2]."
    ), out[r19.PLAN_KEY]


def test_d5_a_changed_indication_is_a_medication_regression() -> None:
    gaps = regression_gaps(r19.plan(), r19.V1, r19.V2, r19.KEYS)
    found = [g for g in gaps if g.section_key == r19.PLAN_KEY and "indication" in g.detail]
    assert len(found) == 1, [g.detail for g in gaps]
    detail = found[0].detail
    assert REGRESSION_PHRASE in detail
    assert "Metformin" in detail and "blood pressure" in detail
    # The gateway's categoriser reads "with a dose" as a medication gap: safety-critical.
    assert "with a dose" in detail
    assert found[0].kind == "ungrounded"


async def test_d5_the_stored_regenerate_keeps_metformins_own_indication() -> None:
    execution = await _regenerated()
    plan_text = _section(execution.document["case_note"], "Plan of Care – Current")
    assert not METFORMIN_FOR_BP.search(plan_text), plan_text
    assert "Metformin increased to 1000mg twice daily due to high sugars [S64 E2]" in plan_text
    # Repaired, so no indication regression is left on the stored note.
    assert not [g for g in execution.coverage.gaps if "indication" in g.detail], [
        g.detail for g in execution.coverage.gaps
    ]


# --- F1 — "Current medications: Metformin 500 mg BD" after today's increase ----------------------


def test_f1_without_a_ledger_the_stale_dose_is_still_seen() -> None:
    details = stale_dose_details(r19.plan(), {r19.TH: r19.V2_TH}, [r19.TH])
    assert len(details) == 1, details
    assert "metformin 500 mg" in details[0] and "1000 mg" in details[0], details
    assert STALE in details[0]


def test_f1_the_coverage_flags_it_as_a_medication_gap() -> None:
    coverage = check_coverage(r19.plan(), r19.whole(**{r19.TH: r19.V2_TH}), {})
    stale = [g for g in coverage.gaps if STALE in g.detail]
    assert len(stale) == 1, [g.detail for g in coverage.gaps]
    assert stale[0].kind == "ungrounded" and stale[0].section_key == r19.TH


def test_f1_the_stale_list_is_marked_as_replaced() -> None:
    marked, closed = mark_stale_doses(r19.plan(), {r19.TH: r19.V2_TH}, [r19.TH])
    assert closed
    assert "Metformin 500 mg BD (since increased to 1000 mg)" in marked[r19.TH], marked


async def test_f1_the_stored_regenerate_never_states_500_mg_as_current() -> None:
    execution = await _regenerated()
    th = _section(execution.document["case_note"], "Treatment History & Response")
    assert "Current medications: Metformin 500 mg BD and" not in th, th
    assert "(since increased to 1000 mg)" in th, th


# --- F3 — a drug continued today is not the earlier record's ------------------------------------


@pytest.mark.parametrize(
    "sentence",
    [
        "Earlier record (2026-06-20): Atorvastatin 10 mg at night continued.",
        "Atorvastatin 10 mg at night continued.",
    ],
)
def test_f3_atorvastatin_continued_today_carries_no_earlier_label(sentence: str) -> None:
    text = f"Aspirin 75mg after breakfast continued [S74 E2]. {sentence}"
    out = _post({r19.PLAN_KEY: text})[r19.PLAN_KEY]
    assert "Earlier record" not in out, out
    assert "Encounter 1 (" not in out, out
    assert re.search(r"Atorvastatin 10 mg at night continued \[[^\]]*S68 E2", out), out


# --- F13 — the clinic's record is labelled in the regenerate too --------------------------------


def test_f13_the_clinic_hypertension_record_is_labelled() -> None:
    out = _post({r19.TH: r19.V2_TH})[r19.TH]
    assert (
        "Earlier record (2025-11-14): History of hypertension was noted, and the patient stopped "
        "taking amlodipine 5 mg once daily in 2026."
    ) in out, out


# --- N5 — encounter 1's story is encounter 1's, under its label ---------------------------------


def test_n5_encounter_1_content_cited_with_todays_line_is_re_cited_to_encounter_1() -> None:
    out = _post({r19.COMPLAINTS: r19.V2_COMPLAINTS})[r19.COMPLAINTS]
    assert "S53 E2" not in out, out
    assert re.search(r"going away when sitting down \[S\d+ E1(?:, S\d+ E1)*\]", out), out
    # It is encounter 1's: written under the encounter's label, after today's lines.
    assert out.index(r19.E1_LEAD) < out.index("going away when sitting down"), out


def test_n5_v1s_uncited_encounter_1_opening_goes_under_its_label() -> None:
    out = _post({r19.COMPLAINTS: r19.V1_COMPLAINTS})[r19.COMPLAINTS]
    assert out.index(r19.E1_LEAD) < out.index("tightness in their chest"), out
    assert out.count("Encounter 1 (") == 1, out


# --- D9 — no false earlier-record gap, no leaked heading lead ------------------------------------


def test_d9_a_word_a_sentence_citing_today_wrote_is_no_earlier_record_term() -> None:
    gaps = regression_gaps(r19.plan(), r19.V1, r19.V2, r19.KEYS)
    assert not [g for g in gaps if "episode" in g.detail], [g.detail for g in gaps]


async def test_d9_the_stored_regenerate_has_no_episode_gap() -> None:
    execution = await _regenerated()
    assert not [g for g in execution.coverage.gaps if "episode" in g.detail], [
        g.detail for g in execution.coverage.gaps
    ]


@pytest.mark.parametrize(
    "text",
    [
        r19.V2_REVIEW,
        # As the model may have answered before the post-pass labelled the record.
        "Review of previous plan: Advised diet control for type 2 diabetes. Started Atorvastatin "
        "10 mg HS.",
    ],
)
def test_d9_the_leaked_review_lead_is_stripped(text: str) -> None:
    out = _post({r19.REVIEW: text})[r19.REVIEW]
    assert "Review of previous plan:" not in out, out
    assert "Earlier record (2026-06-20): Advised diet control for type 2 diabetes." in out, out


def test_d9_a_short_field_label_of_a_compound_heading_is_kept() -> None:
    key = "prepared_by_signatories"
    plan = r19.plan()
    text = "Prepared By: Dr. Menon."
    from harness.services.note_plan.postpass import _without_heading_echo

    assert plan.heading_title(key) == "Prepared By & Signatories"
    assert _without_heading_echo(text, plan.heading_title(key)) == text
