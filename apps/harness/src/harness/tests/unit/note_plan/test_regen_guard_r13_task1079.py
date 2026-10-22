"""TASK-1079 round 13 — the regenerate write-back never repeats a fact or restores a stale value.

e2e r13 (consultation 01a15366…, `.e2e-tools/t1079/note-r13{v1,v2,v3}.md`, `regen-r13v{2,3}.jsonl`):

1. The penicillin allergy repeated (v2, v3 ×5) as lower-case raw fragments: v2's Treatment History
   ended with "Encounter 1 (…): reaction: gives them a rash [S5 E1]. the patient is allergic to
   penicillin [S5 E1]." — v1's statement written back verbatim, split at its ``;``, because the
   regenerate wrote "Allergies: Penicillin (rash)" and the words "reaction" / "allergic" read as
   lost. v3 wrote it back again beside its own allergy sentence. The fact was still stated in other
   words: "reaction" is a label word, "allergic" is "allergy". A statement whose fact the section
   already states is never written back, and what is written back is a whole, capitalised sentence.
2. An earlier encounter's reading is never written back into the current examination beside this
   visit's (v3: "Encounter 1 (…): BP 150/95 mmHg [S8 E1]" above today's "BP 142/90 mmHg [R1]").
   "Blood pressure" is "BP", and a reading this visit superseded is not grounded for a restore.
3. A dose a ledger line names as the one changed FROM ("Metformin increased from 500 mg to
   1000 mg") is the superseded value, never this visit's: v2's gap "states metformin 500 mg as
   current; this visit changed it to 1000 mg" must never be created by the write-back.

Fixtures are the run's own blocks (the round-11 post-pass fixture plan, the same consultation shape)
and the stored notes; no model is called.
"""

from __future__ import annotations

import json
from typing import Any

import pytest

from harness.services.note_plan import regen_sampling
from harness.services.note_plan.models import NotePlanV1
from harness.services.note_plan.regen_guard import regression_gaps, restore_lost_statements
from harness.tests.unit.note_plan.test_coverage_stated_vitals_task1066 import _key
from harness.tests.unit.note_plan.test_postpass_task1079_r11 import PLAN_E2, TODAY_E2

E1_LEAD = "Encounter 1 (2026-10-19 09:02 UTC)"
TH = _key("Treatment History & Response")
EXAM = _key("Clinical Examination Updates")
FINDINGS = _key("New Findings & Complications")
KEYS = [heading.key for heading in PLAN_E2.headings]

#: note-r13v1.md, as stored.
V1 = {
    _key("Patient Identifiers"): "Not discussed",
    _key("Interval Since Last Visit"): "2 minutes",
    _key("Review of Previous Plan & Adherence"): "Sending for a troponin blood test now [S10 E1].",
    _key("Presenting Complaints & Updates"): (
        f"{E1_LEAD}: Patient reports chest tightness for two days, mostly when climbing stairs "
        "[S2 E1]."
    ),
    EXAM: "BP 142/90 mmHg, HR 78 bpm [R1].",
    _key("Investigations Compared"): "ECG is normal and troponin is 12, which is normal [S13 E2].",
    TH: (
        f"Allergies: Penicillin (rash). {E1_LEAD}: Allergy to penicillin; reaction: gives them a "
        "rash [S5 E1]. the patient is allergic to penicillin [S5 E1]. It gives them a rash. "
        "medications: Metformin five hundred milligrams twice daily for their diabetes (since "
        "increased to 1000 mg) [S7 E1]."
    ),
    FINDINGS: (
        "Sugars are high, so Metformin is increased from 500 mg to one thousand milligrams twice "
        "daily [S16 E2, S7 E1]."
    ),
    _key("Plan of Care – Current"): (
        "Increasing Metformin from 500 mg to one thousand milligrams twice daily [S16 E2, S7 E1]. "
        "Starting amlodipine 5mg once daily for the blood pressure [S17 E2]."
    ),
    _key("Follow-Up & Monitoring Strategy"): (
        "Review in four weeks [S20 E2], and come earlier if the chest pain gets worse [S21 E2]."
    ),
    _key("Patient Education & Consent"): "Not discussed",
    _key("Prepared By & Signatories"): "Not discussed",
}

#: v2's run before the write-back: its Treatment History states the allergy in other words.
V2_RUN = {
    **V1,
    _key("Presenting Complaints & Updates"): (
        "The tightness is a bit better today [S15 E2].\n"
        + V1[_key("Presenting Complaints & Updates")]
    ),
    TH: (
        "Allergies: Penicillin (rash) [S5 E1]. Medications: Metformin one thousand milligrams "
        "twice daily for their diabetes [S16 E2]."
    ),
}

#: note-r13v2.md's Treatment History as stored (with round 12's write-back tail).
V2_TH_STORED = (
    "Allergies: Penicillin (rash) [S5 E1]. Medications: Metformin five hundred milligrams twice "
    f"daily for their diabetes [S7 E1]. {E1_LEAD}: reaction: gives them a rash [S5 E1]. the "
    "patient is allergic to penicillin [S5 E1]."
)

#: v3's run before the write-back (note-r13v3.md's Treatment History without its tail).
V3_TH_RUN = (
    f"Allergies: Penicillin (rash) [S5 E1]. {E1_LEAD}: the patient is allergic to penicillin "
    "[S5 E1]. It gives them a rash [S5 E1]. Current medications: Metformin one thousand "
    "milligrams twice daily for their diabetes (increased from 500 mg) [S16 E2, S7 E1]; "
    "Amlodipine 5mg once daily for the blood pressure [S17 E2]."
)


def _with_today(content: str, *, dose_fact: bool = False) -> NotePlanV1:
    """PLAN_E2 with the Today ledger block's content replaced (and, optionally, the ledger's
    critical dose-change fact on the plan)."""
    raw: dict[str, Any] = json.loads(json.dumps(PLAN_E2.model_dump(by_alias=True)))
    for block in raw["blocks"]:
        if block["key"] == TODAY_E2["key"]:
            block["content"] = content
    if dose_fact:
        raw["coverage"]["criticalFacts"] = [
            {
                "factId": "E2-F3",
                "encounterSeq": 2,
                "key": "med:metformin",
                "kind": "dose_change",
                "anchors": ["metformin"],
                "numbers": [{"value": "1000", "unit": "mg"}],
                "citations": ["S16"],
            }
        ]
    return NotePlanV1.model_validate(raw)


#: The round's Today ledger block also carries encounter 1's allergy fact, as the stored notes'
#: "Today's Recorded Facts" box shows it ("Allergic to penicillin; reaction: gives me a rash. [S5 E1]").
ALLERGY_FACT = "E1-F3 allergy: Allergic to penicillin; reaction: gives me a rash. [S5 E1]"
TODAY = f"{TODAY_E2['content']}\n{ALLERGY_FACT}"
PLAN = _with_today(TODAY)


@pytest.fixture(autouse=True)
def _guard_unset(monkeypatch: pytest.MonkeyPatch) -> None:
    async def _setting(_key: str) -> Any:
        return None

    monkeypatch.setattr(regen_sampling, "_platform_setting", _setting)


# --- 1. a fact the section still states is never written back -----------------------------------


def test_v2_the_allergy_stated_in_other_words_is_not_written_back() -> None:
    assert restore_lost_statements(PLAN, V1, V2_RUN, KEYS) == {}


def test_v2_reaction_and_allergic_are_not_lost_terms() -> None:
    gaps = [g for g in regression_gaps(PLAN, V1, V2_RUN, KEYS) if g.section_key == TH]
    assert not [g for g in gaps if "reaction" in g.detail or "allergic" in g.detail]


def test_v3_the_written_back_tail_is_not_written_back_again() -> None:
    previous = {**V2_RUN, TH: V2_TH_STORED}
    current = {**V2_RUN, TH: V3_TH_RUN}

    assert restore_lost_statements(PLAN, previous, current, KEYS) == {}


def test_a_statement_overlapping_what_the_section_states_is_not_written_back() -> None:
    # The sugars are gone from the whole note, but the sentence also restates the tightness the
    # section already has: writing it back would repeat it. It stays a gap for review.
    previous = {
        **V2_RUN,
        FINDINGS: "The tightness is a bit better today; sugars are high [S15 E2, S16 E2].",
    }
    current = {**V2_RUN, FINDINGS: "The tightness is a bit better today [S15 E2]."}
    current[_key("Presenting Complaints & Updates")] = V1[_key("Presenting Complaints & Updates")]

    assert restore_lost_statements(PLAN, previous, current, KEYS) == {}
    assert any(
        g.section_key == FINDINGS and "sugars" in g.detail.lower()
        for g in regression_gaps(PLAN, previous, current, KEYS)
    )


def test_a_lost_lower_case_sentence_is_written_back_whole_and_capitalised() -> None:
    previous = {
        **V2_RUN,
        FINDINGS: "Chest tightness is a bit better today [S15 E2]. sugars are high [S16 E2].",
    }
    current = {**V2_RUN, FINDINGS: "Chest tightness is a bit better today [S15 E2]."}

    assert restore_lost_statements(PLAN, previous, current, KEYS) == {
        FINDINGS: "Chest tightness is a bit better today [S15 E2]. Sugars are high [S16 E2]."
    }


# --- 2. an earlier encounter's reading never goes into this visit's examination ----------------


def test_v3_the_earlier_encounters_reading_is_not_written_back_into_the_exam() -> None:
    previous = {
        **V2_RUN,
        EXAM: f"{E1_LEAD}: BP 150/95 mmHg [S8 E1]. BP 142/90 mmHg, HR 78 bpm [R1].",
    }
    current = {**V2_RUN, EXAM: "Blood pressure 142/90 mmHg, HR 78 bpm [R1]."}

    assert restore_lost_statements(PLAN, previous, current, KEYS) == {}
    assert not [g for g in regression_gaps(PLAN, previous, current, KEYS) if g.section_key == EXAM]


def test_this_visits_lost_reading_is_still_a_gap() -> None:
    previous = {**V2_RUN, EXAM: "BP 142/90 mmHg, HR 78 bpm [R1]."}
    current = {**V2_RUN, EXAM: "HR 78 bpm [R1]."}

    gaps = [g for g in regression_gaps(PLAN, previous, current, KEYS) if g.section_key == EXAM]
    assert gaps and "142/90" in gaps[0].detail


# --- 3. a dose the ledger names as changed-from is superseded ------------------------------------

LEDGER_FROM = TODAY.replace(
    "E2-F3 dose_change: Metformin increased to one thousand milligrams twice daily. [S16 E2]",
    "E2-F3 dose_change: Metformin increased from 500 mg to 1000 mg twice daily. [S16 E2]",
)


@pytest.mark.parametrize("dose_fact", [False, True])
def test_the_changed_from_dose_is_never_written_back(dose_fact: bool) -> None:
    plan = _with_today(LEDGER_FROM, dose_fact=dose_fact)
    previous = {
        **V2_RUN,
        TH: V2_RUN[TH] + f" {E1_LEAD}: Metformin 500 mg twice daily for their diabetes [S7 E1].",
    }
    current = {
        **V2_RUN,
        TH: "Allergies: Penicillin (rash) [S5 E1].",
        FINDINGS: "Sugars are high [S16 E2].",
        _key("Plan of Care – Current"): (
            "Metformin one thousand milligrams twice daily [S16 E2]. Starting amlodipine 5mg once "
            "daily for the blood pressure [S17 E2]."
        ),
    }

    restored = restore_lost_statements(plan, previous, current, KEYS)

    assert "500" not in json.dumps(restored)


def test_the_changed_from_dose_stated_as_current_is_never_written_back() -> None:
    plan = _with_today(LEDGER_FROM)
    previous = {**V2_RUN, TH: V2_RUN[TH] + " Metformin 500 mg twice daily [S16 E2]."}
    current = {
        **V2_RUN,
        TH: "Allergies: Penicillin (rash) [S5 E1].",
        FINDINGS: "Sugars are high [S16 E2].",
        _key("Plan of Care – Current"): "Starting amlodipine 5mg once daily [S17 E2].",
    }

    restored = restore_lost_statements(plan, previous, current, KEYS)

    # The stale "Metformin 500 mg twice daily" is never written back.
    assert TH not in restored
    # TASK-1092 w3b N2 — the plan's own metformin order, dropped by the regenerate, IS written back:
    # its 500 mg is the dose it changed FROM, never stated as current.
    plan_key = _key("Plan of Care – Current")
    assert set(restored) <= {plan_key}
    assert "Metformin from 500 mg to one thousand milligrams" in restored.get(plan_key, "")
    assert "Metformin 500 mg twice daily" not in json.dumps(restored)
