"""TASK-1092 wave-3 lane B — round 18 (``r18_fixture_task1092``): N2, N3, N4, N5, N9, N10, F4.

Every fixture text is the run's own (``note-R18AA-v1.md``, ``note-R18AB-v1.md``,
``note-R18AB-section-regen.md``, ``note-R18AB-whole-regen.md``). The document templates are
owner-frozen. No model is called.

N2  — the section regenerate of Plan of Care – Current (v2) dropped all four medication orders; the
      drugs were still named in Treatment History, so the guard read nothing as lost but "control".
N3  — "Atorvastatin 10 milligrams at night (increased from 500 mg)": metformin's dose origin was
      appended to the END of a medication list, i.e. to the last drug.
N4  — "Troponin I (hs)" → "Troponin the patient (hses)": the person rewrite on lab text.
N5  — encounter 2's "only a little tightness when walking fast from the parking area" [S58 E2],
      cited to the wrong line, was labelled "Encounter 1 (…)" and re-cited to encounter 1.
N9  — the doctor's "Please come back to me today" became "come back to them today".
N10 — encounter 2's FIRST note was guarded against encounter 1's note ("no longer states …
      important, sweaty, straight").
F4  — "Metformin and Atorvastatin are safe with Aspirin [S42 E1]" (the doctor's answer to the
      patient's question, reworded) under Treatment History.
"""

from __future__ import annotations

from typing import Any

import pytest

from harness.services.note_plan import regen_sampling
from harness.services.note_plan.postpass import postprocess_note
from harness.services.note_plan.regen_guard import (
    REGRESSION_PHRASE,
    regression_gaps,
    restore_lost_statements,
)
from harness.tests.unit.note_plan import r18_fixture_task1092 as r18

DRUGS = ("Metformin", "Amlodipine", "Aspirin", "Atorvastatin")


@pytest.fixture(autouse=True)
def _guard_unset(monkeypatch: pytest.MonkeyPatch) -> None:
    async def _setting(_key: str) -> Any:
        return None

    monkeypatch.setattr(regen_sampling, "_platform_setting", _setting)


def _post(sections: dict[str, str], plan=None) -> dict[str, str]:  # type: ignore[no-untyped-def]
    plan = plan or r18.plan()
    return postprocess_note(plan, sections, list(sections)).sections


def _whole(**sections: str) -> dict[str, str]:
    return {key: sections.get(key, "Not discussed") for key in r18.KEYS}


def _v2_whole() -> dict[str, str]:
    return _whole(**{r18.PLAN_KEY: r18.V2_PLAN, r18.TH: r18.V1_TH, r18.EDUCATION: r18.V1_EDUCATION})


# --- N2 — lost medication orders are a safety-critical regression, written back -----------------


def test_n2_a_plan_regenerate_that_drops_the_orders_is_a_medication_gap() -> None:
    gaps = regression_gaps(r18.plan(), {r18.PLAN_KEY: r18.V1_PLAN}, _v2_whole(), [r18.PLAN_KEY])

    orders = [g for g in gaps if g.section_key == r18.PLAN_KEY and "with a dose" in g.detail]
    assert len(orders) == 1, [g.detail for g in gaps]
    detail = orders[0].detail
    assert REGRESSION_PHRASE in detail
    assert orders[0].kind == "ungrounded"
    for drug in DRUGS:
        assert drug in detail, detail
    # The order is asked to be restored, never only "checked against the earlier records".
    assert "Restore" in detail


def test_n2_the_lost_orders_are_written_back_into_the_plan() -> None:
    restored = restore_lost_statements(
        r18.plan(), {r18.PLAN_KEY: r18.V1_PLAN}, _v2_whole(), [r18.PLAN_KEY]
    )
    plan_text = restored[r18.PLAN_KEY]
    assert plan_text.startswith(r18.V2_PLAN), plan_text
    assert "Metformin increased from 500 mg to 1000mg twice daily with meals [S79 E2, S16 E1]." in (
        plan_text
    )
    assert "Amlodipine 5mg once in the morning started for blood pressure control" in plan_text
    assert "Aspirin 75mg after breakfast continued" in plan_text
    assert "Atorvastatin 10 mg at night continued as before" in plan_text
    # The referral the regenerate kept is not written twice.
    assert plan_text.count("treadmill stress test") == 1


def test_n2_once_written_back_the_plan_has_no_order_gap() -> None:
    plan = r18.plan()
    previous = {r18.PLAN_KEY: r18.V1_PLAN}
    whole = _v2_whole()
    whole.update(restore_lost_statements(plan, previous, whole, [r18.PLAN_KEY]))
    gaps = regression_gaps(plan, previous, whole, [r18.PLAN_KEY])
    assert not [g for g in gaps if "with a dose" in g.detail], [g.detail for g in gaps]


def test_n2_a_regenerate_that_keeps_the_orders_has_no_order_gap() -> None:
    v3_plan = (
        "Metformin increased from 500 mg to 1000mg twice daily for blood sugar control [S70 E2, "
        "S79 E2, S16 E1]. Amlodipine 5mg once daily started for blood pressure management [S68 E2, "
        "S79 E2]. Aspirin 75mg after breakfast continued [S80 E2, S72 E2, S82 E2]. Atorvastatin 10 "
        "mg at night continued as before [S72 E2, S82 E2, S16 E1]."
    )
    whole = _whole(**{r18.PLAN_KEY: v3_plan, r18.TH: r18.V1_TH})
    gaps = regression_gaps(r18.plan(), {r18.PLAN_KEY: r18.V1_PLAN}, whole, [r18.PLAN_KEY])
    assert not [g for g in gaps if "with a dose" in g.detail], [g.detail for g in gaps]


def test_n2_an_order_at_a_superseded_dose_is_never_asked_for_or_written_back() -> None:
    previous = {r18.PLAN_KEY: "Metformin 500 mg twice a day continued [S16 E1]."}
    whole = _whole(**{r18.PLAN_KEY: r18.V2_PLAN, r18.TH: r18.V1_TH})
    gaps = regression_gaps(r18.plan(), previous, whole, [r18.PLAN_KEY])
    assert not [g for g in gaps if "with a dose" in g.detail], [g.detail for g in gaps]
    restored = restore_lost_statements(r18.plan(), previous, whole, [r18.PLAN_KEY])
    assert "500 mg" not in restored.get(r18.PLAN_KEY, "")


# --- N10 — an encounter's first note is not guarded against an earlier encounter's note ----------


def _e2_v1_whole() -> dict[str, str]:
    return _whole(
        **{
            r18.PLAN_KEY: r18.V1_PLAN,
            r18.TH: r18.V1_TH,
            r18.EDUCATION: r18.V1_EDUCATION,
        }
    )


def test_n10_encounter_1s_note_is_no_baseline_for_encounter_2s_first_note() -> None:
    plan = r18.plan()
    assert regression_gaps(plan, r18.E1_NOTE, _e2_v1_whole(), r18.KEYS) == []
    assert restore_lost_statements(plan, r18.E1_NOTE, _e2_v1_whole(), r18.KEYS) == {}


def test_n10_encounter_2s_own_previous_version_is_still_the_baseline() -> None:
    previous = {r18.EDUCATION: r18.V1_EDUCATION, r18.PLAN_KEY: r18.V1_PLAN}
    whole = _whole(**{r18.PLAN_KEY: r18.V1_PLAN, r18.TH: r18.V1_TH, r18.EDUCATION: "Not discussed"})
    gaps = regression_gaps(r18.plan(), previous, whole, [r18.EDUCATION])
    assert [g.section_key for g in gaps] == [r18.EDUCATION]


# --- N3 — a dose change's origin is attached to its own drug -------------------------------------


def test_n3_the_origin_follows_metformin_not_the_last_drug_of_the_list() -> None:
    text = (
        "Current medications include Metformin 1,000 milligrams twice daily with meals, Amlodipine "
        "5mg once in the morning, Aspirin 75mg after breakfast, and Atorvastatin 10 milligrams at "
        "night [S79 E2, S80 E2]."
    )
    out = _post({r18.TH: text})[r18.TH]
    assert "at night (increased" not in out, out
    assert "after breakfast (increased" not in out, out
    assert "in the morning (increased" not in out, out
    assert "Metformin 1,000 milligrams twice daily with meals (increased from 500 mg)," in out


def test_n3_a_semicolon_medication_regimen_keeps_the_origin_off_atorvastatin() -> None:
    text = (
        "Patient educated on medication regimen: Metformin 1,000 milligrams twice daily with meals; "
        "Amlodipine 5mg once in the morning; Aspirin 75mg after breakfast; Atorvastatin 10 "
        "milligrams at night [S79 E2, S40 E1]."
    )
    out = _post({r18.EDUCATION: text})[r18.EDUCATION]
    assert "Atorvastatin 10 milligrams at night (increased" not in out, out


def test_n3_a_single_drug_clause_still_says_what_it_changed_from() -> None:
    out = _post({r18.TH: "Metformin 1000mg twice daily with meals [S79 E2]."})[r18.TH]
    assert "(increased from 500 mg)" in out, out


# --- N4 — lab text is never rewritten as speech --------------------------------------------------


def test_n4_troponin_i_in_a_report_cited_sentence_is_kept() -> None:
    out = _post({r18.INVESTIGATIONS: r18.RESULTS_TEXT})[r18.INVESTIGATIONS]
    assert "Troponin I (hs): 12 ng/L" in out, out
    assert "the patient" not in out
    assert "hses" not in out


@pytest.mark.parametrize(
    ("text", "kept"),
    [
        ("Troponin I (hs) was 12 ng/L.", "Troponin I (hs)"),
        ("Factor I level was normal.", "Factor I level"),
        ("Known Type I diabetes.", "Type I diabetes"),
    ],
)
def test_n4_a_capital_i_after_a_lab_name_is_a_numeral(text: str, kept: str) -> None:
    out = _post({r18.INVESTIGATIONS: text})[r18.INVESTIGATIONS]
    assert kept in out, out


def test_n4_a_parenthesised_token_is_never_conjugated() -> None:
    out = _post({r18.COMPLAINTS: "I (rarely) feel breathless at night [S26 E1]."})[r18.COMPLAINTS]
    assert "(rarely)" in out, out
    assert "rarelies" not in out


# --- N9 — the doctor's own "me" is not the patient ----------------------------------------------


def test_n9_the_doctors_come_back_to_me_is_never_them() -> None:
    out = _post({r18.E1_EDUCATION: r18.E1_EDUCATION_TEXT}, r18.plan_e1())[r18.E1_EDUCATION]
    assert "them today" not in out, out
    # TASK-1094 R3-A — the imperative said to the patient is written as the advice it records.
    assert "Advised to come back today with the results" in out or "back to me today" in out, out


def test_n9_the_patients_own_words_are_still_the_third_person() -> None:
    text = "I get a rash all over my body [S14 E1]."
    out = _post({r18.COMPLAINTS: text}, r18.plan())[r18.COMPLAINTS]
    assert "my body" not in out, out


# --- N5 — today's line is searched before an earlier encounter ----------------------------------


def test_n5_a_miscited_line_of_today_is_re_cited_to_today_not_labelled_encounter_1() -> None:
    text = (
        "Since this morning, the tightness has been a little better; the patient has not climbed "
        "stairs since then [S56 E2]. There was only a little tightness when walking fast from the "
        "parking area, which went away in a minute [S57 E2]."
    )
    out = _post({r18.COMPLAINTS: text})[r18.COMPLAINTS]
    assert "Encounter 1 (" not in out, out
    assert "went away in a minute [S58 E2]" in out, out


# --- F4 — an answer about drug safety is counselling, not a medication fact ---------------------


def test_f4_the_reworded_safety_answer_leaves_treatment_history_for_education() -> None:
    out = _post({r18.E1_TH: r18.E1_TH_TEXT, r18.E1_EDUCATION: "Not discussed"}, r18.plan_e1())
    assert "safe with" not in out[r18.E1_TH], out[r18.E1_TH]
    assert "Atorvastatin 10 mg HS started" in out[r18.E1_TH]
    assert "safe with Aspirin [S42 E1]" in out[r18.E1_EDUCATION], out[r18.E1_EDUCATION]


def test_f4_without_an_education_section_the_safety_answer_stays() -> None:
    # TASK-1092 w6a F4 (owner rule) — the answer is moved word for word, never dropped: with no
    # education / counselling section among the sections written, it stays where it is.
    out = _post({r18.E1_TH: r18.E1_TH_TEXT}, r18.plan_e1())[r18.E1_TH]
    assert "Metformin and Atorvastatin are safe with Aspirin [S42 E1]" in out, out
    assert "Atorvastatin 10 mg HS started" in out
