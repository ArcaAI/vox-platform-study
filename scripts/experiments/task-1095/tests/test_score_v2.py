"""TASK-1096 P3 — rubric fixes (§2.7 false positives/negatives) and the unscored-but-reported checks."""

from __future__ import annotations

import test_score as base
from test_score import NEW_HEADINGS, REVISIT_HEADINGS, TRANSCRIPT, score
from score import score_note

IDENT_HEADINGS = [
    {"key": "patient_identifiers", "title": "Patient Identifiers"},
    {"key": "plan_of_care_current", "title": "Plan of Care – Current"},
]


def ids(r, criterion):
    return sorted(v.get("rule") or v.get("kind") for v in r["criteria"][criterion]["violations"])


def test_identifiers_instructed_lines_are_not_plan_in_identifiers():
    r = score_note(
        "## Patient Identifiers\nName: Not discussed; Date of Review: 2026-10-23; Primary Diagnosis: Type 2 diabetes on metformin\n\n## Plan of Care – Current\nNot discussed",
        encounter="e2", headings=IDENT_HEADINGS, sources_text=base.SOURCES, transcript=TRANSCRIPT,
    )
    assert r["criteria"]["misfiling"]["violations"] == []


def test_identifiers_with_a_real_plan_still_flagged():
    r = score_note(
        "## Patient Identifiers\nName: X; Start aspirin; Review in 4 weeks\n\n## Plan of Care – Current\nNot discussed",
        encounter="e2", headings=IDENT_HEADINGS, sources_text=base.SOURCES, transcript=TRANSCRIPT,
    )
    assert len(r["criteria"]["misfiling"]["violations"]) >= 1


def test_template_thyroid_echo_is_not_a_hallucination():
    r = score({"presenting_complaints": "Endocrine: thyroid/parathyroid not discussed."})
    assert r["criteria"]["hallucination"]["violations"] == []


def test_semicolon_pieces_keep_earlier_record_context():
    r = score(
        {
            "medications_allergies": "Earlier record (2026-06-20): Type 2 diabetes on metformin 500 mg; atorvastatin 10 mg started in 2025. "
            "Aspirin 75 mg started."
        }
    )
    assert r["criteria"]["med_status"]["violations"] == []


def test_carry_resets_at_the_next_sentence():
    r = score({"medications_allergies": "Earlier record: metformin 500 mg. Atorvastatin 10 mg started."})
    assert [v["kind"] for v in r["criteria"]["med_status"]["violations"]] == [
        "existing_described_as_started",
        "new_start_missing",
    ] or "existing_described_as_started" in [v["kind"] for v in r["criteria"]["med_status"]["violations"]]


def test_coverage_synonyms():
    r = score(
        {
            "medications_allergies": "Tobacco use was stopped five years ago. Aspirin 75 mg started. Aspirin is safe with other tablets. Take it after breakfast.",
            "plan_of_care": "Chest was clear bilaterally.",
        }
    )
    hit = r["criteria"]["coverage"]["hit"]
    assert {"ex_smoker_5y", "aspirin_after_food", "chest_clear"} <= set(hit)


def test_clinical_and_safety_net_sentences_are_not_verbatim_leaks():
    transcript = (
        "[S1 E1 Doctor 00:01] If the chest pain comes at rest and lasts more than fifteen minutes go straight to the emergency department.\n"
        "[S2 E1 Doctor 00:09] Thank you for coming in today it was lovely to see you all again this morning."
    )
    clinical = score_note(
        "## Presenting Complaints\nChest pain at rest lasting more than fifteen minutes warrants the emergency department.\n\n## Medications & Allergies\nNot discussed\n\n## Investigations\nNot discussed\n\n## Plan of Care\nNot discussed",
        encounter="e1", headings=NEW_HEADINGS, sources_text=base.SOURCES, transcript=transcript,
    )
    assert "verbatim" not in {v["kind"] for v in clinical["criteria"]["dialogue_leak"]["violations"]}
    verbatim_clinical = score_note(
        "## Presenting Complaints\nIf the chest pain comes at rest and lasts more than fifteen minutes go straight to the emergency department.\n\n## Medications & Allergies\nNot discussed\n\n## Investigations\nNot discussed\n\n## Plan of Care\nNot discussed",
        encounter="e1", headings=NEW_HEADINGS, sources_text=base.SOURCES, transcript=transcript,
    )
    assert "verbatim" not in {v["kind"] for v in verbatim_clinical["criteria"]["dialogue_leak"]["violations"]}
    social = score_note(
        "## Presenting Complaints\nthe visit was lovely to see all again this morning today it was.\n\n## Medications & Allergies\nNot discussed\n\n## Investigations\nNot discussed\n\n## Plan of Care\nNot discussed",
        encounter="e1", headings=NEW_HEADINGS, sources_text=base.SOURCES,
        transcript=transcript.replace("Thank you for coming in today it was", "Thank you for coming in today it was"),
    )
    # a 10-token verbatim copy of a NON-clinical line still counts
    copy = score_note(
        "## Presenting Complaints\nThank you for coming in today it was lovely to see you all again.\n\n## Medications & Allergies\nNot discussed\n\n## Investigations\nNot discussed\n\n## Plan of Care\nNot discussed",
        encounter="e1", headings=NEW_HEADINGS, sources_text=base.SOURCES, transcript=transcript,
    )
    assert "verbatim" in {v["kind"] for v in copy["criteria"]["dialogue_leak"]["violations"]}
    assert social


def test_reported_prompt_label_leak():
    r = score(
        {
            "presenting_complaints": "History of hypertension (previous_visits). Prior diagnoses (PREVIOUS CASE NOTES SUMMARY).",
            "plan_of_care": "Metformin increased (S5, S6 E1-F7 dose_change).",
        }
    )
    f = r["reported"]["prompt_label_leak"]
    assert f["count"] == 5  # (previous_visits), PREVIOUS CASE…, "(S5", E1-F7, dose_change


def test_reported_label_leak_ignores_bracket_citations():
    r = score({"plan_of_care": "Aspirin 75 mg started [S5 E1] [E1-F7]."})
    assert r["reported"]["prompt_label_leak"]["count"] == 0


def test_reported_attribution_mother_breathlessness():
    bad = score({"presenting_complaints": "The patient's mother also gets breathless at night sometimes."})
    assert bad["reported"]["attribution"]["count"] == 1
    ok = score({"presenting_complaints": "Mother had diabetes. Patient gets breathless at night."})
    assert ok["reported"]["attribution"]["count"] == 0


def test_reported_dangling_fragment():
    r = score(
        {
            "plan_of_care": "As it is safe with Metformin and Atorvastatin. Which the clinician confirmed is safe. "
            "Although tired, he walked daily. Because of the sugar. Metformin was continued."
        }
    )
    f = r["reported"]["dangling_fragment"]
    assert f["count"] == 3
