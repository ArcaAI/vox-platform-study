"""TASK-1096 lane P2 (TASK-1095 report §6.2, §6.4) — post-pass only; Document templates frozen.

D2. "Earlier record (2026-06-20) documented Type 2 diabetes on metformin 500 mg BD … [S6 E1]." (no
    colon after the label) is an earlier record's sentence: ``_existing_medicines_not_started`` must
    not write "Already taking" in front of it ("Already taking Earlier record (…) documented …").
D3. When the drug-dose rail removes the part of a sentence that states an unsupported dose, it
    removes the dependent span with it ("as it is safe with Metformin and Atorvastatin"), so no
    fragment-only sentence is left; what is a proper clause ("; ECG … were ordered today") stays.
"""

from __future__ import annotations

from typing import Any

import pytest

from harness.services.note_plan import regen_sampling
from harness.services.note_plan.drug_dose_binding import is_fragment
from harness.services.note_plan.postpass import postprocess_note
from harness.tests.unit.note_plan import r19b_fixture_task1092 as r19b
from harness.tests.unit.note_plan.test_coverage_stated_vitals_task1066 import _key, _plan


@pytest.fixture(autouse=True)
def _guard_unset(monkeypatch: pytest.MonkeyPatch) -> None:
    async def _setting(_key: str) -> Any:
        return None

    monkeypatch.setattr(regen_sampling, "_platform_setting", _setting)


# --- D2 — an earlier record's sentence is never rewritten "Already taking" ------------------------

RECORD = (
    "Earlier record (2026-06-20) documented Type 2 diabetes on metformin 500 mg BD and Atorvastatin "
    "ten milligrams at night [S16 E1]."
)
RECORD_STARTED = RECORD.replace(" [S16 E1].", " started [S16 E1].")


def _post(sections: dict[str, str]) -> dict[str, str]:
    return postprocess_note(r19b.plan_e1(), sections, list(sections)).sections


@pytest.mark.parametrize(
    "written",
    [
        RECORD,
        RECORD_STARTED,
        RECORD_STARTED.replace("documented", "recorded"),
        "- " + RECORD_STARTED,
        "- Earlier record (2026-06-20) has metformin 500 mg BD and Atorvastatin 10 mg at night "
        "started [S16 E1].",
    ],
)
def test_d2_a_record_sentence_without_a_colon_is_not_rewritten_already_taking(written: str) -> None:
    out = _post({r19b.E1_TH: written})[r19b.E1_TH]
    assert "Already taking" not in out, out


def test_d2_a_record_sentence_that_says_started_is_the_records_wording() -> None:
    text = (
        "Earlier record (2026-06-20) documented metformin 500 mg BD and Atorvastatin 10 mg at "
        "night started [S16 E1]."
    )
    out = _post({r19b.E1_TH: text})[r19b.E1_TH]
    assert "Already taking" not in out, out
    assert "documented" in out and "started" in out, out


def test_d2_todays_sentence_still_gets_already_taking() -> None:
    out = _post({r19b.E1_TH: r19b.E1_TH_TEXT})[r19b.E1_TH]
    assert out.startswith("Already taking Metformin 500 mg BD"), out


# --- D3 — the rail removes the whole dependent span -----------------------------------------------

TITLES = ["Plan of Care", "Treatment History"]
PLAN_KEY, TH = (_key(title) for title in TITLES)
VISIT = (
    "[S1 E1 Doctor 00:03] What medicines are you taking now.\n"
    "[S2 E1 Patient 00:08] Metformin 500 mg twice a day and atorvastatin 10mg at night.\n"
    "[S3 E1 Doctor 00:15] I am starting aspirin 75mg once daily after breakfast, which is safe "
    "with metformin and atorvastatin.\n"
    "[S4 E1 Doctor 00:20] We will do an ECG and a troponin blood test today.\n"
)
PLAN = _plan(
    [
        {
            "key": "encounter_1",
            "role": "encounter_transcript",
            "label": "Encounter 1 transcript (new visit)",
            "content": VISIT,
        }
    ],
    TITLES,
)


def _plan_text(text: str) -> tuple[str, Any]:
    result = postprocess_note(PLAN, {PLAN_KEY: text, TH: "Not discussed"}, [PLAN_KEY, TH])
    return result.sections[PLAN_KEY], result


def test_d3_a_dependent_as_clause_is_removed_with_the_dose_clause() -> None:
    out, result = _plan_text(
        "HbA1c was also ordered for diabetes management. Aspirin 150 mg after breakfast, as it is "
        "safe with Metformin and Atorvastatin [S3 E1]."
    )
    assert out == "HbA1c was also ordered for diabetes management.", out
    assert [g for g in result.gaps if "with a dose" in g.detail], result.gaps


def test_d3_a_dependent_which_clause_goes_but_the_next_main_clause_stays() -> None:
    out, _ = _plan_text(
        "Aspirin 150 mg after breakfast, which the clinician confirmed is safe with Metformin and "
        "Atorvastatin [S3 E1]; ECG and a troponin blood test were ordered today [S4 E1]."
    )
    assert out == "ECG and a troponin blood test were ordered today [S4 E1].", out


def test_d3_no_comma_dependent_clause_leaves_no_bare_drug_name() -> None:
    out, _ = _plan_text(
        "Aspirin 150 mg after breakfast as it is safe with Metformin and Atorvastatin [S3 E1]."
    )
    assert "Atorvastatin" not in out and "safe" not in out, out
    assert out in ("", "Not discussed"), out


def test_d3_a_supported_sentence_is_untouched() -> None:
    text = "Aspirin 75 mg after breakfast, as it is safe with Metformin and Atorvastatin [S3 E1]."
    out, result = _plan_text(text)
    assert out == text, out
    assert not [g for g in result.gaps if "with a dose" in g.detail], result.gaps


# --- is_fragment ----------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "sentence",
    [
        "As it is safe with Metformin and Atorvastatin [S8 E1].",
        "Which the clinician confirmed is safe with Metformin and Atorvastatin [S8 E1].",
        "That it is safe with Metformin.",
        "Because it is safe with Metformin [S8 E1]",
        "- While taking Metformin and Atorvastatin [S8 E1].",
        "Atorvastatin [S8 E1].",
        "",
    ],
)
def test_is_fragment_true(sentence: str) -> None:
    assert is_fragment(sentence)


@pytest.mark.parametrize(
    "sentence",
    [
        "HbA1c was also ordered for diabetes management.",
        "ECG and a troponin blood test were ordered today [S4 E1].",
        "As the pain resolves, the patient was advised to rest [S4 E1].",
        "That was explained to the patient [S4 E1].",
        "Which medicines are you taking?",
        "Aspirin 75 mg after breakfast [S3 E1].",
    ],
)
def test_is_fragment_false(sentence: str) -> None:
    assert not is_fragment(sentence)
