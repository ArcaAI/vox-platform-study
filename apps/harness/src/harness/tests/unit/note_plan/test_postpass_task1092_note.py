"""TASK-1092 lane NOTE — the final note's post-pass on the round-17 rerun (``r17c_fixture_task1092``).

Every fixture text is the run's own (``note-R17CA-v1.md``, ``note-R17CB-v1.md``,
``note-R17CB-whole-regen.md``); the document templates are owner-frozen, so each fix rewrites,
re-cites, labels or moves text between the sections the template has. No model is called.

F4 — "Yes, it is safe with Metformin and Atorvastatin. Take it after breakfast [S42 E1]." under
     Treatment History (revisit) and Medications & Allergies (new visit): the doctor's reply, copied.
     Round 17's rule only read a citation on the answer's own sentence; here it closes the NEXT one.
F13 — "Occasional palpitations reported previously." under encounter 1's History of Illness is the
     2025-11-14 case sheet's "ocassional palpitations", unlabelled: "previously" read as a label.
X4 — "Heart sounds were normal, no murmur. Chest clear on both sides." under encounter 2's
     Clinical Examination Updates are encounter 1's examination [S34 E1], written as today's.
X5 — "Patient reports mild ankle swelling or dizziness as a potential side effect of amlodipine …
     [S72 E2]" under New Findings: the doctor's counselling ("Some people get mild ankle swelling or
     dizziness at first"), recorded as a symptom.
X2 — "No changes to the plan were made based on Encounter 2." under Review of Previous Plan, though
     this visit raised metformin and started amlodipine.
N7 — the whole regenerate's complaints restate encounter 1's complaint, cited [S58 E2] ("A little
     better. I have not climbed stairs since then").
"""

from __future__ import annotations

from harness.services.note_plan.postpass import postprocess_note, restore_missing_facts
from harness.tests.unit.note_plan import r17c_fixture_task1092 as r17


def _post(sections: dict[str, str], plan=None) -> dict[str, str]:  # type: ignore[no-untyped-def]
    plan = plan or r17.plan()
    return postprocess_note(plan, sections, list(sections)).sections


def _final(sections: dict[str, str], plan=None) -> dict[str, str]:  # type: ignore[no-untyped-def]
    """The executor's order: the post-pass, then the ledger / transcript restore."""
    plan = plan or r17.plan()
    out = postprocess_note(plan, sections, list(sections)).sections
    out, _ = restore_missing_facts(plan, out, list(sections))
    return out


# --- F4 — the doctor's reply is not a medication fact --------------------------------------------


#: TASK-1092 w6a F4 (owner rule) — the reply leaves the medications / treatment section for the
#: education section word for word (its answer word aside), never dropped.
_MOVED_REPLY = "It is safe with Metformin and Atorvastatin. Take it after breakfast [S42 E1]."


def test_f4_the_reply_and_its_instruction_go_from_treatment_history() -> None:
    out = _final({r17.TH: r17.V1_TH, r17.EDUCATION: "Not discussed"})
    th = out[r17.TH]
    assert "Yes" not in th, th
    assert "it is safe with" not in th.lower()
    assert "Take it after breakfast" not in th
    assert "[S42 E1]" not in th
    # The rest of the section is untouched.
    assert "Current medications include Metformin 1,000 milligrams twice daily" in th
    assert "Atorvastatin 10 mg at night [S79 E2]." in th
    assert _MOVED_REPLY in out[r17.EDUCATION], out[r17.EDUCATION]


def test_f4_the_reply_goes_from_encounter_1s_medications() -> None:
    education = "patient_education_consent"
    out = _post({r17.MEDS: r17.E1_MEDS, education: "Not discussed"}, r17.plan_e1())
    meds = out[r17.MEDS]
    assert "it is safe with" not in meds.lower(), meds
    assert "Take it after breakfast" not in meds
    assert meds.startswith("Allergies: Penicillin, rash [S19 E1].")
    assert "Atorvastatin ten milligrams at night [S21 E1]." in meds
    assert _MOVED_REPLY in out[education], out[education]


def test_f4_an_answer_shaped_reply_without_the_yes_goes_from_a_medications_section() -> None:
    text = (
        "Allergies: Penicillin, rash [S19 E1]. It is safe with Metformin and Atorvastatin. Take "
        "it after breakfast [S42 E1]."
    )
    education = "patient_education_consent"
    out = _post({r17.MEDS: text, education: "Not discussed"}, r17.plan_e1())
    assert out[r17.MEDS] == "Allergies: Penicillin, rash [S19 E1].", out
    assert out[education] == _MOVED_REPLY, out


def test_f4_the_same_advice_written_as_education_stays() -> None:
    text = "Aspirin is safe with Metformin and Atorvastatin. Take it after breakfast [S42 E1]."
    key = "patient_education_consent"
    out = _post({key: text}, r17.plan_e1())[key]
    assert out == text


# --- F13 — a clinic complaint "reported previously" is the record's -----------------------------


def test_f13_a_previously_reported_clinic_complaint_carries_its_record_label() -> None:
    out = _final({r17.HOI: r17.E1_HOI}, r17.plan_e1())[r17.HOI]
    assert out.startswith("Earlier record (2025-11-14): Occasional palpitations"), out
    assert out.count("Occasional palpitations") == 1


def test_f13_a_previously_stated_fact_this_consultation_states_is_not_labelled() -> None:
    text = "Chest tightness on climbing stairs reported previously [S5 E1, S6 E1]."
    out = _post({r17.HOI: text}, r17.plan_e1())[r17.HOI]
    assert "Earlier record" not in out, out


# --- X4 — encounter 1's examination is not today's ----------------------------------------------


def test_x4_encounter_1s_exam_findings_carry_their_encounter_in_the_revisit_exam() -> None:
    out = _final({r17.EXAM: r17.V1_EXAM})[r17.EXAM]
    today, _, earlier = out.partition(r17.E1_LEAD)
    assert "pulse was 82 [S68 E2]" in today, out
    assert "Heart sounds" not in today and "Chest clear" not in today, out
    assert "Heart sounds were normal, no murmur" in earlier
    assert "Chest clear on both sides" in earlier
    assert "[S34 E1]" in earlier
    # One encounter label for the block.
    assert out.count("Encounter 1 (") == 1, out


def test_x4_a_finding_this_visit_states_stays_today() -> None:
    text = "Ankle swelling not seen today. No murmur heard [S68 E2]."
    out = _post({r17.EXAM: text})[r17.EXAM]
    assert "Encounter 1" not in out, out


# --- X5 — counselling is not a symptom ----------------------------------------------------------


def test_x5_a_side_effect_warning_moves_from_findings_to_education_as_advice() -> None:
    out = _final({r17.FINDINGS: r17.V1_FINDINGS, r17.EDUCATION: r17.V1_EDUCATION})
    assert "ankle swelling" not in out[r17.FINDINGS], out[r17.FINDINGS]
    assert out[r17.FINDINGS].startswith("HbA1c is 9.2%")
    education = out[r17.EDUCATION]
    assert "Patient reports" not in education
    assert "mild ankle swelling or dizziness" in education, education
    assert "[S72 E2]" in education
    assert education.startswith("Patient advised to use the lift")


def test_x5_without_an_education_section_the_warning_is_rephrased_in_place() -> None:
    out = _post({r17.FINDINGS: r17.V1_FINDINGS})[r17.FINDINGS]
    assert "Patient reports mild ankle" not in out, out
    assert "mild ankle swelling or dizziness" in out
    assert "[S72 E2]" in out


def test_x5_a_side_effect_the_patient_reports_stays_a_finding() -> None:
    # "Yes! After breakfast, as you said, no stomach upset" is the PATIENT's own line [S62 E2].
    text = "Patient reports no stomach upset as a side effect of aspirin [S62 E2]."
    out = _post({r17.FINDINGS: text})[r17.FINDINGS]
    assert out == text


# --- X2 — "no changes to the plan" is false when a dose changed --------------------------------


def test_x2_a_false_no_change_claim_goes_from_the_review() -> None:
    out = _post({r17.REVIEW: r17.V1_REVIEW})[r17.REVIEW]
    assert "No changes" not in out, out
    assert out == "Encounter 1's orders and plan were reviewed."


def test_x2_other_no_change_wordings_go_too() -> None:
    for claim in (
        "The plan remains unchanged.",
        "Medications were unchanged.",
        "No changes were made.",
        "No change in the treatment plan.",
    ):
        out = _post({r17.REVIEW: f"Encounter 1's orders and plan were reviewed. {claim}"})
        assert claim not in out[r17.REVIEW], (claim, out)


def test_x2_a_no_change_claim_stays_when_this_visit_changed_nothing() -> None:
    plan = r17._plan(
        [
            r17.CLINIC,
            r17.E1,
            {
                **r17.E2,
                "content": "\n".join(
                    line
                    for line in r17.E2_LINES.splitlines()
                    if not line.startswith(("[S69 E2", "[S70 E2"))
                ),
            },
        ],
        r17.TITLES,
    )
    out = _post({r17.REVIEW: r17.V1_REVIEW}, plan)[r17.REVIEW]
    assert "No changes to the plan" in out, out


def test_x2_a_finding_unchanged_is_no_plan_claim() -> None:
    text = (
        "Chest tightness unchanged on exertion [S58 E2]. ECG unchanged from the morning [S51 E2]."
    )
    out = _post({r17.COMPLAINTS: text})[r17.COMPLAINTS]
    assert "unchanged on exertion" in out and "ECG unchanged" in out, out


# --- N7 — a sentence cites the line that states it ----------------------------------------------


def test_n7_encounter_1s_complaint_is_re_cited_and_labelled_as_encounter_1() -> None:
    out = _final({r17.COMPLAINTS: r17.V3_COMPLAINTS})[r17.COMPLAINTS]
    # TASK-1092 w5a N5 — today's lines are written before encounter 1's block, never under its label.
    rest, _, head = out.partition(f"{r17.E1_LEAD}: ")
    head = f"{r17.E1_LEAD}: {head}"
    assert rest.startswith("Since this morning"), out
    assert head.startswith(f"{r17.E1_LEAD}: The patient reported a tightness"), out
    assert "[S58 E2]" not in head, head
    assert "S11 E1" in head  # "Sometimes I feel a little shot of breath with it"
    assert "S5 E1" in head  # "For the last two days I have had a tightness in my chest"
    # The sentences that S58 / S60 E2 do state keep their citations.
    assert "not climbed stairs since then [S58 E2]" in rest
    assert "went away in a minute [S60 E2]" in rest


def test_n7_a_restatement_its_cited_line_supports_keeps_its_citation() -> None:
    text = "Chest tightness is a little better since this morning [S58 E2]."
    out = _post({r17.COMPLAINTS: text})[r17.COMPLAINTS]
    assert out == text
