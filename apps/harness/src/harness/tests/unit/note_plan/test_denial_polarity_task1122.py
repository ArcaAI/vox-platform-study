"""TASK-1122 AC-10, AC-11, AC-16 — a denied symptom is not written as present; a spoken list is read by
its answer; an allergy sentence with no allergy in its cited lines stays, with a gap.

Fixtures are TASK-1118 text as ASR wrote it (``evidence/13-ui-e2e/*/S1-E1-transcript.txt``), cut to the
span the guard reads, and its clean test data. All names are synthetic. Every guard is tested both ways.
"""

from __future__ import annotations

from typing import Any

from harness.services.note_plan.denial_polarity import denied_findings_out
from harness.services.note_plan.models import CoverageGap
from harness.services.note_plan.postpass import postprocess_note
from harness.tests.unit.note_plan.clinical_guards_fixture import _plan
from harness.tests.unit.note_plan.test_coverage_stated_vitals_task1066 import _key

COMPLAINT = "Presenting Complaints"
PAST = "Past History"
FAMILY = "Family History"
PLAN = "Plan of Care"
ALLERGIES = "Allergies"
TITLES = [COMPLAINT, PAST, FAMILY, PLAN, ALLERGIES]


def _block(*rows: str) -> dict[str, Any]:
    return {
        "key": "encounter_1",
        "role": "encounter_transcript",
        "label": "Encounter 1 transcript (new-visit, 2026-11-02 03:40 UTC) — the CURRENT visit",
        "content": "\n".join(rows),
    }


def _guard(rows: list[str], title: str, text: str) -> tuple[str, list[CoverageGap]]:
    plan = _plan([_block(*rows)], TITLES)
    sections = {_key(title): text}
    gaps: list[CoverageGap] = []
    denied_findings_out(plan, sections, [_key(title)], gaps)
    return sections[_key(title)], gaps


class TestAc10DenialInCleanText:
    ROWS = [
        "[S1 E1 Doctor 00:00] Any bone pain or lumps?",
        "[S2 E1 Patient 00:02] No bone pain. No lumps.",
        "[S3 E1 Doctor 00:04] Fever?",
        "[S4 E1 Patient 00:06] Yes, fever for two days.",
    ]

    def test_a_denied_symptom_stated_as_present_goes_with_a_gap(self) -> None:
        text, gaps = _guard(self.ROWS, COMPLAINT, "She has bone pain [S2 E1].")
        assert "bone pain" not in text
        assert text == "Not discussed"
        assert len(gaps) == 1 and "bone pain" in gaps[0].detail
        assert gaps[0].section_key == _key(COMPLAINT)

    def test_only_the_denied_item_of_a_list_goes(self) -> None:
        text, gaps = _guard(self.ROWS, COMPLAINT, "She reports fever, bone pain and lumps [S2 E1].")
        assert "fever" in text and "She reports" in text
        assert "bone pain" not in text and "lumps" not in text
        assert len(gaps) == 2

    def test_a_plain_no_answers_the_question_before_it(self) -> None:
        rows = ["[S1 E1 Doctor 00:00] Any night sweats?", "[S2 E1 Patient 00:02] No, doctor."]
        text, gaps = _guard(rows, COMPLAINT, "Night sweats [S1 E1].")
        assert "sweats" not in text.lower() and gaps

    def test_a_note_sentence_stating_the_denial_stays(self) -> None:
        for sentence in ("No bone pain [S2 E1].", "She denies bone pain [S2 E1]."):
            text, gaps = _guard(self.ROWS, COMPLAINT, sentence)
            assert text == sentence and gaps == []

    def test_an_affirmed_symptom_stays(self) -> None:
        rows = ["[S1 E1 Doctor 00:00] Any cough?", "[S2 E1 Patient 00:02] A little cough."]
        text, gaps = _guard(rows, COMPLAINT, "A little cough [S2 E1].")
        assert text == "A little cough [S2 E1]." and gaps == []

    def test_a_later_affirmation_keeps_it(self) -> None:
        rows = [
            "[S1 E1 Patient 00:00] No cough.",
            "[S2 E1 Patient 00:40] Actually I do get cough at night.",
        ]
        text, gaps = _guard(rows, COMPLAINT, "Cough at night [S2 E1].")
        assert text == "Cough at night [S2 E1]." and gaps == []

    def test_a_scoped_denial_says_nothing_of_the_symptom(self) -> None:
        rows = [
            "[S1 E1 Patient 00:00] No pain at rest.",
            "[S2 E1 Patient 00:40] Only when I walk fast.",
        ]
        text, gaps = _guard(rows, COMPLAINT, "Pain [S2 E1].")
        assert text == "Pain [S2 E1]." and gaps == []

    def test_a_denial_of_now_keeps_the_past_episode(self) -> None:
        rows = ["[S1 E1 Patient 00:00] No fever now."]
        text, gaps = _guard(rows, COMPLAINT, "Fever last week.")
        assert text == "Fever last week." and gaps == []

    def test_a_relative_with_the_denied_disease_stays(self) -> None:
        rows = [
            "[S1 E1 Doctor 00:00] Any diabetes?",
            "[S2 E1 Patient 00:02] No.",
            "[S3 E1 Doctor 00:04] In the family?",
        ]
        for title, sentence in (
            (FAMILY, "Diabetes [S2 E1]."),
            (COMPLAINT, "Mother has diabetes [S2 E1]."),
        ):
            text, gaps = _guard(rows, title, sentence)
            assert text == sentence and gaps == []

    def test_advice_about_the_denied_symptom_stays(self) -> None:
        sentence = "Return if bone pain develops [S2 E1]."
        text, gaps = _guard(self.ROWS, COMPLAINT, sentence)
        assert text == sentence and gaps == []
        text, gaps = _guard(self.ROWS, PLAN, "Watch for bone pain.")
        assert text == "Watch for bone pain." and gaps == []

    def test_an_earlier_record_with_no_cited_line_stays(self) -> None:
        sentence = "Earlier record (2026-03-10): Bone pain in January."
        text, gaps = _guard(self.ROWS, PAST, sentence)
        assert text == sentence and gaps == []


class TestAc11ListThenAnswer:
    GEN = [
        "[S165 E1 Speaker 01:00] Any heart to any heart attack? stroke Kidney pain pain live in a life.",
        "[S166 E1 Speaker 01:05] Live a problem asthma, asthma, asthma TB, TB",
        "[S167 E1 Speaker 01:08] Nonetheless, none of these none of these Dr Dr",
        "[S168 E1 Speaker 01:10] Now tell me Now tell me exactly",
    ]
    RHEUM = [
        "[S130 E1 Speaker 01:00] only better with divine's month nails Nails are still Dry.",
        "[S131 E1 Speaker 01:03] Dry Dry eyes dry mouth",
        "[S132 E1 Speaker 01:05] Hair loss sensitive sensitivity",
        "[S133 E1 Speaker 01:07] No Sir Dr Walter ന്ന് are you are you taking asons",
    ]
    BREN = [
        "[S54 E1 Speaker 01:00] വെറ്റിങ്കിൽ feeling Feelинг hot Weight loss weight loss ൽ ന്നോ ലേ",
        "[S55 E1 Speaker 01:03] actually, I actually, I gained a little actually, I gained a little weight",
    ]
    HEME = [
        "[S60 E1 Speaker 01:00] sensitivity to sunlight? ലോ റാശ്ലോ? new joints ലേക്ക്ക് ൽ new mouth",
        "[S61 E1 Speaker 01:03] not sweating that night New bone pain new lump Headache, headache",
        "[S62 E1 Speaker 01:06] blaring of vision നെ Weakness or weakness of ന്റെ any limb?",
        "[S63 E1 Speaker 01:09] Sometimes when I get up quickly but no headache and no vision problem",
    ]

    def test_gen_none_of_these_settles_the_list(self) -> None:
        text, gaps = _guard(self.GEN, PAST, "History of asthma and TB [S166 E1, S167 E1].")
        assert text == "Not discussed"
        words = {w for g in gaps for w in g.detail.lower().replace('"', " ").split()}
        assert {"asthma", "tb"} <= words

    def test_gen_with_the_earlier_record_label_the_post_pass_gave_it(self) -> None:
        sentence = "Earlier record (2025-12-18): History of asthma and TB [S166 E1, S167 E1]."
        text, gaps = _guard(self.GEN, PAST, sentence)
        assert "asthma" not in text and gaps

    def test_rheum_no_sir_settles_the_list(self) -> None:
        text, gaps = _guard(
            self.RHEUM,
            COMPLAINT,
            "Dry eyes, dry mouth, hair loss, sensitivity [S131 E1, S132 E1, S133 E1].",
        )
        assert text == "Not discussed"
        assert len(gaps) == 4

    def test_rheum_other_sentences_stay(self) -> None:
        keep = "Persistent pain and swelling right wrist [S1 E1]."
        text, _ = _guard(self.RHEUM, COMPLAINT, f"{keep} Dry eyes, dry mouth [S131 E1, S133 E1].")
        assert text == keep

    def test_bren_an_answer_naming_one_item_decides_that_item_only(self) -> None:
        text, gaps = _guard(
            self.BREN,
            COMPLAINT,
            "Swelling of the neck noticed 3 months ago [S16 E1], feeling hot weight loss [S54 E1].",
        )
        assert "weight loss" not in text
        assert "feeling hot" in text
        assert "neck" in text
        details = " ".join(g.detail for g in gaps)
        assert "weight loss" in details and "feeling hot" in details

    def test_a_list_followed_by_yes_stays(self) -> None:
        rows = [
            "[S1 E1 Speaker 00:00] Dry eyes dry mouth hair loss",
            "[S2 E1 Speaker 00:03] Yes Dr",
        ]
        text, gaps = _guard(rows, COMPLAINT, "Dry eyes, dry mouth, hair loss [S1 E1].")
        assert text == "Dry eyes, dry mouth, hair loss [S1 E1]." and gaps == []

    def test_a_list_with_no_answer_stays_and_raises_a_gap(self) -> None:
        rows = [
            "[S1 E1 Speaker 00:00] Dry eyes dry mouth hair loss",
            "[S2 E1 Speaker 00:03] Now tell me about the medicines you are taking",
        ]
        text, gaps = _guard(rows, COMPLAINT, "Dry eyes, dry mouth [S1 E1].")
        assert text == "Dry eyes, dry mouth [S1 E1]."
        assert len(gaps) == 2 and all("no answer" in g.detail for g in gaps)

    def test_heme_has_no_answer_so_it_stays_with_a_gap_and_stays_a_known_miss(self) -> None:
        text, gaps = _guard(self.HEME, COMPLAINT, "New bone pain, new lump [S61 E1].")
        assert text == "New bone pain, new lump [S61 E1]."
        assert len(gaps) == 2 and all("no answer" in g.detail for g in gaps)

    def test_heme_a_plain_denial_later_takes_the_headache_alone(self) -> None:
        text, gaps = _guard(
            self.HEME,
            COMPLAINT,
            "She experienced body pain, new joints, mouth sores, and headache.",
        )
        assert "headache" not in text
        assert "body pain" in text and "mouth sores" in text and "She experienced" in text
        assert any("headache" in g.detail and "no answer" not in g.detail for g in gaps)

    def test_a_complaint_stated_elsewhere_is_not_taken_by_a_list(self) -> None:
        rows = [
            "[S1 E1 Speaker 00:00] My left knee pain is there for two weeks",
            "[S2 E1 Speaker 00:30] left knee pain fever cough",
            "[S3 E1 Speaker 00:33] No Sir",
        ]
        text, gaps = _guard(rows, COMPLAINT, "Left knee pain and fever [S1 E1, S2 E1].")
        assert "knee pain" in text and "fever" not in text
        assert all("knee" not in g.detail for g in gaps)

    def test_a_list_said_by_the_patient_is_no_question(self) -> None:
        rows = [
            "[S1 E1 Patient 00:00] Fever, cough, body pain.",
            "[S2 E1 Patient 00:03] No.",
        ]
        text, gaps = _guard(rows, COMPLAINT, "Fever, cough and body pain [S1 E1].")
        assert text == "Fever, cough and body pain [S1 E1]." and gaps == []

    def test_asr_run_on_after_a_no_denies_only_the_word_after_it(self) -> None:
        # TASK-1118 ORTH S2-E2, as ASR wrote it: the effusion is denied, the calcium is a medicine.
        rows = ["[S1 E1 Speaker 00:00] the knee no effusion calcium tablets daily"]
        text, gaps = _guard(rows, COMPLAINT, "Calcium [S1 E1]. Effusion [S1 E1].")
        assert "Calcium" in text and "Effusion" not in text
        assert not [gap for gap in gaps if "Calcium" in gap.detail and "Removed" in gap.detail]

    def test_a_list_of_nothing_a_note_finds_raises_no_gap_outside_a_findings_section(self) -> None:
        rows = [
            "[S1 E1 Speaker 00:00] same keepers keep the same diet and keep genital hygiene food care"
        ]
        text, gaps = _guard(rows, PLAN, "Keep genital hygiene [S1 E1].")
        assert text == "Keep genital hygiene [S1 E1]." and gaps == []

    def test_a_letter_spelled_out_is_no_finding(self) -> None:
        rows = ["[S1 E1 Speaker 00:00] pylori positivity P, P, P, L, R, E positivity platelets"]
        text, gaps = _guard(rows, COMPLAINT, "P, L, R, E [S1 E1].")
        assert text == "P, L, R, E [S1 E1]." and gaps == []

    def test_a_question_between_the_list_and_the_no_keeps_the_list(self) -> None:
        rows = [
            "[S1 E1 Speaker 00:00] Left knee right knee fever",
            "[S2 E1 Speaker 00:03] Any vomiting?",
            "[S3 E1 Speaker 00:05] No Sir",
        ]
        text, gaps = _guard(rows, COMPLAINT, "Fever [S1 E1]. Vomiting [S2 E1].")
        assert "Fever" in text and "Vomiting" not in text


class TestAc16AllergySupport:
    ORTH = [
        "[S57 E1 Speaker 01:00] Please do not Acercliffe not call her anac, or any such pain killers",
    ]
    DIET = [
        "[S151 E1 Speaker 01:00] Any phone-ൽ food allergies ന്റെ food allergies",
        "[S152 E1 Speaker 01:03] milk wheat nuts ല്ലെങ്കിൽ",
        "[S153 E1 Speaker 01:05] Do you use? Do you smoke?",
    ]

    # AC-16 changed: the sentence used to be removed, but the review replayed "Penicillin made my lips
    # swell" going the same way. Dropping a true allergy is worse than keeping a false one.
    def test_orth_advice_is_no_allergy_and_stays_with_a_gap(self) -> None:
        text, gaps = _guard(self.ORTH, ALLERGIES, "Acercliffe allergy. [S57 E1]")
        assert text == "Acercliffe allergy. [S57 E1]"
        assert len(gaps) == 1 and "states an allergy to" in gaps[0].detail
        assert "Kept in the note" in gaps[0].detail

    def test_orth_under_the_heading_with_no_allergy_word_in_the_sentence(self) -> None:
        written = "Acercliffe anac, or any such pain killers with the patient's sugar [S57 E1]."
        text, gaps = _guard(self.ORTH, ALLERGIES, written)
        assert text == written and gaps

    def test_diet_a_question_before_keeps_it_with_the_unanswered_gap(self) -> None:
        text, gaps = _guard(self.DIET, ALLERGIES, "Wheat nuts [S152 E1].")
        assert "Wheat nuts" in text
        assert len(gaps) == 1 and "no answer" in gaps[0].detail

    def test_a_stated_allergy_stays_in_any_wording(self) -> None:
        for line in (
            "I am allergic to sulfa.",
            "Penicillin gives me a rash.",
            "Sulfa does not suit me.",
            "I got a reaction after aspirin.",
        ):
            text, gaps = _guard(
                [f"[S9 E1 Patient 00:00] {line}"], ALLERGIES, "Sulfa allergy [S9 E1]."
            )
            assert text == "Sulfa allergy [S9 E1]." and gaps == [], line

    def test_nothing_cited_or_none_known_stays(self) -> None:
        for sentence in (
            "No known allergies [S57 E1].",
            "Allergy: penicillin (rash).",
            "Not discussed",
        ):
            text, gaps = _guard(self.ORTH, ALLERGIES, sentence)
            assert text == sentence and gaps == [], sentence

    def test_an_allergy_stated_in_another_section_is_read_too(self) -> None:
        text, gaps = _guard(self.ORTH, PAST, "Allergic to anac [S57 E1].")
        assert text == "Allergic to anac [S57 E1]." and gaps


class TestPostPassCallsIt:
    def test_postprocess_note_applies_the_guard(self) -> None:
        plan = _plan([_block(*TestAc11ListThenAnswer.GEN)], TITLES)
        post = postprocess_note(
            plan, {_key(PAST): "History of asthma and TB [S166 E1, S167 E1]."}, [_key(PAST)]
        )
        assert "asthma" not in post.sections[_key(PAST)].lower()
        assert any("asthma" in g.detail for g in post.gaps)
