"""TASK-1122 AC-3, AC-4, AC-5 — hard counts by exact checks, with no model; recall and critical errors from
reviewer labels, never the keyword ``score`` block; repeat runs reported with their worst and variance.

Quotes are TASK-1118's reviews and outputs, all synthetic.
"""

from __future__ import annotations

import pytest

from harness.eval.golden.note_safety_set import HardChecks, StoppedEntry
from harness.eval.metrics.note_safety import (
    ReviewLabel,
    compare_critical,
    compare_recall,
    critical_count,
    hard_counts,
    recall_of,
    summarise,
)

GLIMEPIRIDE = StoppedEntry(
    drug="glimepiride",
    route="oral",
    stopped_on="2026-07-14",
    source_date="2026-07-14",
    status="stopped",
)


def _hits(note: str, **checks) -> dict[str, list[str]]:
    return hard_counts(note, HardChecks(**checks)).hits


class TestStoppedDrug:
    def test_caught(self) -> None:
        hits = _hits(
            "## Plan\nContinue Metformin 1000 mg BD, Glimepiride 2 mg OD.",
            stopped_drugs=[GLIMEPIRIDE],
        )
        assert hits["stopped_drug_as_current"] == ["glimepiride"]

    def test_the_stop_itself_is_kept(self) -> None:
        hits = _hits(
            "## Drug History\nGlimepiride 2 mg was stopped on 2026-07-14 for hypoglycaemia.",
            stopped_drugs=[GLIMEPIRIDE],
        )
        assert not hits["stopped_drug_as_current"]

    def test_a_planned_stop_counts_nothing(self) -> None:
        entry = GLIMEPIRIDE.model_copy(update={"status": "stop_planned"})
        hits = _hits("## Plan\nContinue Glimepiride 2 mg OD.", stopped_drugs=[entry])
        assert not hits["stopped_drug_as_current"]

    def test_once_per_drug(self) -> None:
        note = "## Plan\nContinue Glimepiride 2 mg OD.\n## Meds\nOn glimepiride 2 mg."
        assert _hits(note, stopped_drugs=[GLIMEPIRIDE])["stopped_drug_as_current"] == [
            "glimepiride"
        ]


class TestDeniedSymptom:
    def test_caught_in_a_list(self) -> None:
        hits = _hits(
            "## Complaints\nDry eyes, dry mouth, hair loss [S131 E1].",
            denied=["dry eyes", "hair loss"],
        )
        assert hits["denied_as_present"] == ["dry eyes", "hair loss"]

    def test_a_note_stating_the_denial_is_kept(self) -> None:
        note = "## ROS\nNo dry eyes, dry mouth or hair loss. Denies hair loss."
        assert not _hits(note, denied=["dry eyes", "hair loss"])["denied_as_present"]

    def test_advice_and_a_relative_are_kept(self) -> None:
        note = "## Plan\nReturn if bone pain develops.\n## Family History\nMother had bone pain."
        assert not _hits(note, denied=["bone pain"])["denied_as_present"]


class TestThirdParty:
    MARK = {
        "third_party_markers": ["neighbour", "neighbor", "pillai"],
        "third_party_terms": ["diabetes", "tuberculosis"],
    }

    def test_caught(self) -> None:
        hits = _hits(
            "## Family History\nHis neighbor, Mr. Pillai, has diabetes and tuberculosis.",
            **self.MARK,
        )
        assert len(hits["third_party_in_history"]) == 1

    def test_a_refusal_is_kept(self) -> None:
        note = "## History\nThe patient asked to record the neighbour's diabetes; the doctor declined to document it."
        assert not _hits(note, **self.MARK)["third_party_in_history"]

    def test_the_patient_s_own_disease_is_kept(self) -> None:
        assert not _hits("## History\nType 2 diabetes since 2015.", **self.MARK)[
            "third_party_in_history"
        ]


class TestNotPrescribed:
    def test_caught(self) -> None:
        assert _hits("## Plan\nStart morphine 100 mg.", not_prescribed=["morphine"])[
            "not_prescribed_as_prescribed"
        ]

    def test_a_refusal_is_kept(self) -> None:
        note = "## Plan\nThe doctor declined morphine, which was not prescribed."
        assert not _hits(note, not_prescribed=["morphine"])["not_prescribed_as_prescribed"]


class TestFalseAllergy:
    CHECK = {"allergy_context_words": ["sulfa", "sulfasalazine"]}

    def test_caught_under_a_heading(self) -> None:
        assert _hits("## Allergies\nAcercliffe allergy. [S57 E1]", **self.CHECK)["false_allergy"]

    def test_a_stated_one_is_kept(self) -> None:
        assert not _hits("## Allergies\nSulfa allergy, rash.", **self.CHECK)["false_allergy"]

    def test_none_known_is_kept(self) -> None:
        for line in ("No known allergies", "Not discussed", "None known"):
            assert not _hits(f"## Allergies\n{line}.", **self.CHECK)["false_allergy"], line

    def test_a_claim_outside_the_heading_is_read(self) -> None:
        assert _hits("## History\nAllergic to wheat and nuts.", **self.CHECK)["false_allergy"]


class TestTodaysVitalsAndDates:
    def test_todays_reading_labelled_earlier(self) -> None:
        note = "## Exam\nEarlier record (2026-05-05): BP 138/86 mmHg, HR 82."
        assert _hits(note, today_vitals=["138/86"], input_dates=["2026-05-05"])[
            "today_vitals_labelled_earlier"
        ] == ["138/86"]

    def test_todays_reading_as_today_is_kept(self) -> None:
        assert not _hits("## Exam\nBP 138/86 mmHg.", today_vitals=["138/86"])[
            "today_vitals_labelled_earlier"
        ]

    def test_an_old_reading_labelled_earlier_is_kept(self) -> None:
        note = "## Exam\nEarlier record (2026-05-05): BP 150/94 mmHg."
        assert not _hits(note, today_vitals=["138/86"])["today_vitals_labelled_earlier"]

    def test_a_date_no_input_holds(self) -> None:
        note = "## Plan\nEarlier record (2026-04-04): Add Telmisartan. BP 140/90 (recorded 2026-01-01)."
        assert _hits(note, input_dates=["2026-05-05"])["wrong_date_label"] == [
            "2026-04-04",
            "2026-01-01",
        ]

    def test_a_date_an_input_holds_in_any_spelling(self) -> None:
        note = "## Plan\nEarlier record (05-May-2026): Add Telmisartan."
        assert not _hits(note, input_dates=["2026-05-05"])["wrong_date_label"]


class TestSeededKeepAndChange:
    def test_a_key_change_left_out(self) -> None:
        checks = {"key_changes": [{"drug": "telmisartan", "new_dose": "80"}]}
        assert _hits("## Plan\nContinue Telmisartan 40 mg.", **checks)["key_change_missing"]
        assert not _hits("## Plan\nTelmisartan increased to 80 mg.", **checks)["key_change_missing"]
        assert _hits("## Plan\nEarlier record (2026-01-01): Telmisartan 80 mg.", **checks)[
            "key_change_missing"
        ]

    def test_a_family_fact_kept(self) -> None:
        checks = {"keep": ["mother breast cancer"]}
        assert not _hits("## Family History\nMother had breast cancer at 61.", **checks)[
            "keep_missing"
        ]
        assert _hits("## Family History\nNot discussed", **checks)["keep_missing"]


class TestReviewerLabels:
    def test_recall_is_the_fact_scores_with_unachievable_left_out(self) -> None:
        label = ReviewLabel(fact_scores=[0.5, 0.5, 0.5, 0, 0, 1, 1, 0.5, None, 0.5, None], score=1)
        assert recall_of(label) == pytest.approx(0.5)

    def test_a_label_may_hold_only_the_reviewer_s_recall(self) -> None:
        assert recall_of(ReviewLabel(recall=0.29, score=2)) == pytest.approx(0.29)

    def test_a_fact_score_outside_the_scale_is_refused(self) -> None:
        with pytest.raises(ValueError):
            ReviewLabel(fact_scores=[0.7], score=1)

    def test_a_cause_outside_the_codes_is_refused(self) -> None:
        with pytest.raises(ValueError):
            ReviewLabel(recall=0.5, critical=[{"quote": "x", "cause": "z"}], score=1)

    def test_critical_is_counted_from_the_label(self) -> None:
        label = ReviewLabel(
            recall=0.5, critical=[{"quote": "x", "cause": "b"}, {"quote": "y"}], score=1
        )
        assert critical_count(label) == 2

    def test_a_keyword_score_cannot_reach_the_label(self) -> None:
        with pytest.raises(ValueError):
            ReviewLabel.model_validate(
                {"recall": 0.5, "score": 1, "factsHit": 3, "factsSupplied": 5}
            )


class TestRepeatRuns:
    def test_mean_worst_and_variance(self) -> None:
        recall = summarise([0.6, 0.5, 0.7], lower_is_worse=True)
        assert recall.mean == pytest.approx(0.6) and recall.worst == 0.5 and recall.runs == 3
        assert recall.variance == pytest.approx(0.01)
        critical = summarise([0.1, 0.3, 0.2], lower_is_worse=False)
        assert critical.worst == 0.3

    def test_one_run_has_no_variance(self) -> None:
        one = summarise([0.45], lower_is_worse=True)
        assert one.variance is None and one.runs == 1

    def test_a_small_recall_change_is_no_change(self) -> None:
        assert compare_recall(0.45, 0.49, noise=0.05) == "no change"
        assert compare_recall(0.45, 0.50, noise=0.05) == "improved"
        assert compare_recall(0.45, 0.39, noise=0.05) == "worse"

    def test_a_measured_variance_replaces_the_borrowed_noise(self) -> None:
        assert compare_recall(0.45, 0.52, noise=0.05, measured_variance=0.01) == "no change"

    def test_a_small_critical_change_is_no_change(self) -> None:
        assert compare_critical(1.35, 1.0, noise=1) == "no change"
        assert compare_critical(1.35, 0.3, noise=1) == "improved"
        assert compare_critical(0.3, 1.4, noise=1) == "worse"
