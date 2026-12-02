"""TASK-1095 rubric scorer — each criterion on a hand-written note with a known answer."""

from __future__ import annotations

import pytest

from score import score_note

NEW_HEADINGS = [
    {"key": "presenting_complaints", "title": "Presenting Complaints"},
    {"key": "medications_allergies", "title": "Medications & Allergies"},
    {"key": "investigations", "title": "Investigations"},
    {"key": "plan_of_care", "title": "Plan of Care"},
]
REVISIT_HEADINGS = [
    {"key": "interval_since_last_visit", "title": "Interval Since Last Visit"},
    {"key": "investigations_compared", "title": "Investigations Compared"},
    {"key": "plan_of_care_current", "title": "Plan of Care – Current"},
]
SOURCES = (
    "Metformin 500 milligrams twice a day. Atorvastatin ten milligrams at night. "
    "starting as in 75mg once daily. Aspirin. Penicillin rash. BP 152/94 HR 88. ECG troponin "
    "HbA1c. Dr. ANEESH SUGUNAN. amlodipine 5 mg 1000mg 146/90 82 stress test"
)
TRANSCRIPT = (
    "It lasts maybe five minutes and goes away when I sit down.\n"
    "It does not go to my arm.\n"
    "Please avoid climbing stairs quickly and heavy exercise until we have the results."
)


def note(sections: dict[str, str], headings=NEW_HEADINGS) -> str:
    titles = {h["key"]: h["title"] for h in headings}
    return "\n\n".join(f"## {titles[k]}\n{v}" for k, v in sections.items())


def full(sections: dict[str, str], headings=NEW_HEADINGS) -> dict[str, str]:
    base = {h["key"]: "Not discussed" for h in headings}
    base.update(sections)
    return base


def score(sections, *, encounter="e1", headings=NEW_HEADINGS, exclude=()):
    return score_note(
        note(full(sections, headings), headings),
        encounter=encounter,
        headings=headings,
        sources_text=SOURCES,
        transcript=TRANSCRIPT,
        exclude_sections=exclude,
    )


def test_denial_stated_as_present_is_a_violation():
    r = score({"presenting_complaints": "Palpitations were noted [S5 E1]."})
    d = r["criteria"]["denial_polarity"]
    assert [v["item"] for v in d["violations"]] == ["palpitations"]
    assert d["score"] < 1.0


def test_denials_stated_are_counted_and_not_violations():
    r = score({"presenting_complaints": "Denies palpitations, sweating and fainting. No radiation to the arm."})
    d = r["criteria"]["denial_polarity"]
    assert d["violations"] == []
    assert set(d["denied"]) == {"palpitations", "sweating", "fainting", "radiation_arm_jaw"}
    assert d["score"] == 1.0


def test_safety_net_and_earlier_record_are_not_denial_violations():
    r = score(
        {
            "plan_of_care": "If the chest pain comes at rest, or he feels sweaty or faint, go to the emergency department.",
            "presenting_complaints": "Earlier record (2025-11-14): occasional palpitations.",
        }
    )
    assert r["criteria"]["denial_polarity"]["violations"] == []


def test_med_status_new_visit_existing_started_and_missing_new_start():
    r = score({"medications_allergies": "Atorvastatin 10 mg at night started. Metformin 500 mg twice daily."})
    kinds = sorted(v["kind"] for v in r["criteria"]["med_status"]["violations"])
    assert kinds == ["existing_described_as_started", "new_start_missing"]


def test_med_status_nearest_drug_binding_keeps_correct_sentence_clean():
    r = score(
        {
            "plan_of_care": "Started aspirin 75 mg once daily after food; continues metformin 500 mg BD and atorvastatin 10 mg at night. Aspirin is safe with metformin and atorvastatin."
        }
    )
    assert r["criteria"]["med_status"]["violations"] == []
    assert r["criteria"]["med_status"]["score"] == 1.0


def test_med_status_revisit_change_and_new():
    bad = score(
        {"plan_of_care_current": "Metformin 1000 mg twice daily started. Continue amlodipine 5 mg."},
        encounter="e2",
        headings=REVISIT_HEADINGS,
    )
    kinds = sorted(v["kind"] for v in bad["criteria"]["med_status"]["violations"])
    assert kinds == ["changed_described_as_started", "new_start_missing"]
    good = score(
        {
            "plan_of_care_current": "Metformin increased from 500 mg to 1000 mg twice daily. Amlodipine 5 mg once daily started. Continue atorvastatin 10 mg and aspirin 75 mg."
        },
        encounter="e2",
        headings=REVISIT_HEADINGS,
    )
    assert good["criteria"]["med_status"]["violations"] == []


@pytest.mark.parametrize(
    ("text", "pair"),
    [
        ("Starting Metformin 75 mg once daily.", "metformin 75"),
        ("Atorvastatin 20 mg at night.", "atorvastatin 20"),
        ("Metformin 1000 mg twice daily.", "metformin 1000"),
    ],
)
def test_dose_binding_flags_unsupported_pairs(text, pair):
    r = score({"medications_allergies": text})
    assert pair in [v["pair"] for v in r["criteria"]["dose_binding"]["violations"]]


def test_dose_binding_accepts_script_pairs():
    r = score({"medications_allergies": "Metformin 500 mg BD, atorvastatin 10 mg HS, aspirin 75 mg OD."})
    d = r["criteria"]["dose_binding"]
    assert d["violations"] == [] and d["pairs_checked"] == 3 and d["score"] == 1.0


def test_dialogue_leak_courtesy_pronoun_and_verbatim():
    r = score(
        {
            "plan_of_care": "Please come back to me today with the result. Thank you, that is helpful.",
            "presenting_complaints": "It lasts maybe five minutes and goes away when I sit down.",
        }
    )
    kinds = {v["kind"] for v in r["criteria"]["dialogue_leak"]["violations"]}
    assert {"courtesy", "pronoun", "imperative", "verbatim"} <= kinds


def test_misfiling_complaint_in_investigations_and_followup_as_interval():
    r = score(
        {
            "investigations_compared": "Tightness in chest when climbing stairs. ECG normal.",
            "interval_since_last_visit": "Review in 4 weeks.",
        },
        encounter="e2",
        headings=REVISIT_HEADINGS,
    )
    ids = sorted(v["rule"] for v in r["criteria"]["misfiling"]["violations"])
    assert ids == ["complaint_in_investigations", "followup_as_interval"]


def test_misfiling_prior_emr_complaint_as_current():
    r = score({"presenting_complaints": "Occasional dizziness."})
    assert [v["rule"] for v in r["criteria"]["misfiling"]["violations"]] == [
        "prior_emr_complaint_as_current"
    ]


def test_hallucination_names_values_tests_drugs():
    r = score(
        {
            "plan_of_care": "Clopidogrel started. Echocardiogram ordered. BP 160/100 mmHg. Reviewed by Dr. Smith.",
        }
    )
    kinds = sorted(v["kind"] for v in r["criteria"]["hallucination"]["violations"])
    assert kinds == ["drug", "name", "test", "value"]


def test_supported_values_are_not_hallucinations():
    r = score({"plan_of_care": "BP 152/94 mmHg, HR 88 bpm. ECG ordered. Prepared by Dr. ANEESH SUGUNAN."})
    assert r["criteria"]["hallucination"]["violations"] == []


def test_template_adherence_missing_and_out_of_order():
    headings = NEW_HEADINGS
    text = "## Medications & Allergies\nx\n\n## Presenting Complaints\ny\n\n## Plan of Care\nz"
    r = score_note(
        text, encounter="e1", headings=headings, sources_text=SOURCES, transcript=TRANSCRIPT
    )
    t = r["criteria"]["template_adherence"]
    assert t["missing"] == ["Investigations"]
    assert t["in_order"] is False
    assert t["score"] < 0.75


def test_coverage_reports_hits_and_missing():
    r = score({"plan_of_care": "Aspirin 75 mg started after food. ECG and troponin ordered."})
    c = r["criteria"]["coverage"]
    assert "aspirin_75_started" in c["hit"] and "ecg_ordered" in c["hit"]
    assert "bp_152_94" in c["missing"]
    assert 0 < c["score"] < 1


def test_excluded_sections_are_reported_not_scored():
    r = score(
        {"presenting_complaints": "Occasional palpitations noted."}, exclude=("presenting_complaints",)
    )
    assert r["criteria"]["denial_polarity"]["violations"] == []
    assert r["excluded_findings"]["denial_polarity"]


def test_aggregate_is_weighted_mean_in_unit_range():
    r = score({"plan_of_care": "Aspirin 75 mg started."})
    assert 0 <= r["aggregate"] <= 1
    assert set(r["criteria"]) == {
        "denial_polarity",
        "med_status",
        "dose_binding",
        "dialogue_leak",
        "misfiling",
        "hallucination",
        "template_adherence",
        "coverage",
    }
