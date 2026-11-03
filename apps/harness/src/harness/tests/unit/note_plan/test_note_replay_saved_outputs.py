"""The merged post-pass over the saved TASK-1118 outputs (``harness.eval.note_replay``): what it takes out and
what it must not. All data is synthetic; no model is called. A proxy: the notes predate the guards, and saved
transcripts have no segment labels, so a check reading a cited line cannot fire here.
"""

from __future__ import annotations

import pytest

from harness.eval.note_replay import ReplayedNote, replay_saved_outputs, sections_of, totals_of

#: track -> category -> (saved notes as they stand, after the post-pass).
EXPECTED = {
    "live": {
        "stopped_drug_as_current": (7, 4),
        "denied_as_present": (7, 0),
        "third_party_in_history": (0, 0),
        "not_prescribed_as_prescribed": (0, 0),
        "today_vitals_labelled_earlier": (8, 0),
        "key_change_missing": (0, 0),
        "keep_missing": (0, 0),
    },
    "text": {
        "stopped_drug_as_current": (0, 0),
        "denied_as_present": (0, 0),
        "third_party_in_history": (5, 0),
        "not_prescribed_as_prescribed": (0, 0),
        "today_vitals_labelled_earlier": (0, 0),
        "key_change_missing": (0, 0),
        "keep_missing": (0, 0),
    },
}
#: A removal these categories count must show on the report.
_GUARDED = ("stopped_drug_as_current", "denied_as_present", "third_party_in_history")


@pytest.fixture(scope="module")
def replayed() -> list[ReplayedNote]:
    return replay_saved_outputs()


def test_it_reads_every_saved_note(replayed: list[ReplayedNote]) -> None:
    totals = totals_of(replayed)
    assert (totals["live"].notes, totals["text"].notes) == (17, 38)


@pytest.mark.parametrize("track", sorted(EXPECTED))
def test_the_counts_before_and_after(replayed: list[ReplayedNote], track: str) -> None:
    total = totals_of(replayed)[track]
    found = {c: (total.before[c], total.after[c]) for c in EXPECTED[track]}
    assert found == EXPECTED[track]


def test_no_note_got_worse_in_any_category(replayed: list[ReplayedNote]) -> None:
    worse = [
        (note.case_id, category)
        for note in replayed
        for category, hits in note.after.items()
        if set(hits) - set(note.before[category]) and category != "false_allergy"
    ]
    assert worse == []


def test_a_note_that_lost_a_guarded_statement_asks_for_review(replayed: list[ReplayedNote]) -> None:
    silent = [
        note.case_id
        for note in replayed
        if any(len(note.after[c]) < len(note.before[c]) for c in _GUARDED) and note.status != "gaps"
    ]
    assert silent == []


def test_the_true_stop_in_sonc_stays(replayed: list[ReplayedNote]) -> None:
    sonc = next(note for note in replayed if note.case_id == "SONC-new_visit")
    assert "amlodipine, was discontinued due to ankle swelling" in sonc.note_after


def test_a_note_splits_into_its_headings() -> None:
    assert sections_of("Lead.\n## Plan of Care\nReview.\n\n**Allergies**\nNone.") == {
        "note": ("Note", "Lead."),
        "plan_of_care": ("Plan of Care", "Review."),
        "allergies": ("Allergies", "None."),
    }
