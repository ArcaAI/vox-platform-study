"""Coverage and the stored note on the live V2g notes (wave-9 verify, three patients, three encounters).

What the live notes and gap lists got wrong, each pinned here on a plan shaped like the live one
(same transcript script; the composed prompts were not captured, so the ledger lines are written
the way ``renderLedgerFact`` renders them):

* W7L-1 (P3 encounter 3): "1000 mg in Treatment History & Response is not supported" — the clause
  cites ``[E1-F2 dose_change]``, an encounter-1 fact whose ledger line says it is
  "(superseded by E3-F2)", and E3-F2 is the 1000 mg change. A dose written with a trailing slash
  ("1000mg/ -twice", "500mg/bd") was not read as a dose at all.
* W7L-2 (P1 encounter 3): the stored prose kept "(superseded by E2-F7)", copied from the ledger, and
  the stale-dose gap fired on the very sentence that says its dose was superseded.
* W7L-3 (P1, P3): "order fact is not stated in the note: will." / "…: perform." — the fact's only
  anchor is a word that names nothing (the ledger's key term), so the gap named nothing and could
  never be satisfied by a note naming the ordered tests.
* Z1-4: block, encounter and fact-id citations reached the stored note ("[Encounter 1, Today]",
  "[PRE-SUMMARY, PREVIOUS VISITS]", "[PERSONAL HISTORY]", "[S21, E1-F6, E1-F7]"). They are resolved
  for checking; the stored note keeps segment labels only.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from harness.services.note_plan import coverage
from harness.services.note_plan.coverage import check_coverage, extract_numbers
from harness.services.note_plan.executor import NoteCallRequest, NoteCallResult, execute_plan
from harness.services.note_plan.models import NotePlanV1

_BASE: dict[str, Any] = json.loads(
    Path(__file__).with_name("live_two_encounter_plan_task1045.json").read_text("utf-8")
)

ENCOUNTER_1 = "\n".join(
    [
        "[S7 E1 Patient 00:29] Yes, I am allergic to penicillin. It gave me a bad rash and swelling",
        "[S9 E1 Doctor 00:42] I take Metformin 500 milligrams twice daily for diabetes",
        "[S17 E1 Patient 01:14] Your blood pressure today is 152/94 and your pulse is 88",
        "[S18 E1 Doctor 01:20] I am going to order an ECG, a troponin test",
        "[S20 E1 Doctor 01:28] I will increase amlodipine to 10mg once daily. and continue "
        "metformin 500mg twice daily",
        "[S21 E1 Patient 01:37] I am also starting Aspirin 75mg once daily. and at a vastatin 40mg "
        "at night",
        "[S33 E1 Doctor 02:41] I take Metformin 500mg twice daily for diabetes",
        "[S42 E1 Doctor 03:19] I am going to order an ECG, a troponin test. , a lipid profile, and "
        "an HbA1c",
    ]
)
LEDGER_1 = "\n".join(
    [
        "E1-F2 medication: Patient takes Metformin 500 milligrams twice daily. [S9, S33] "
        "(superseded by E3-F2)",
        "E1-F6 medication: Patient is starting Aspirin 75mg once daily. [S21]",
        "E1-F7 medication: Patient is starting a statin at 40mg at night. [S21]",
        "E1-F10 order: I will order a lipid profile and an HbA1c. [S42]",
    ]
)
ENCOUNTER_3 = "\n".join(
    [
        "[S61 E3 Doctor 04:42] Your ECG is normal and the troponin is negative",
        "[S63 E3 Doctor 04:48] Your HbA1c is 8.2, so I am increasing Metformin to 1000mg/d/ "
        "-twice daily",
        "[S67 E3 Patient 05:13] Your HbA1c is 8.2. So I am increasing Metformin to 1000mg. -twice "
        "daily",
    ]
)
TODAY = "\n".join(
    [
        "E1-F4 allergy: Patient is allergic to penicillin. [S7]",
        "E3-F2 dose_change: Metformin increased to 1000mg/d/ -twice daily [S63, S67]",
        "Vitals stated in this consultation: BP 152/94 mmHg [S17 E1], HR 88 bpm [S17 E1]",
    ]
)
PRE_SUMMARY = "- Medications Prescribed (Latest Note):\n    - Rosuvastatin 20mg 0-0-1"

TITLES = {
    "treatment_history_response": "Treatment History & Response",
    "investigations_compared": "Investigations Compared",
    "plan_of_care_current": "Plan of Care – Current",
}


def _fact(fact_id: str, kind: str, key: str, anchors: list[str], citations: list[str], **kw: Any):
    return {
        "factId": fact_id,
        "encounterSeq": int(fact_id[1]),
        "key": key,
        "kind": kind,
        "anchors": anchors,
        "numbers": kw.get("numbers", []),
        "citations": citations,
    }


FACTS = [
    _fact("E1-F4", "allergy", "allergy:penicillin", ["penicillin"], ["S7"]),
    _fact(
        "E3-F2",
        "dose_change",
        "medication:metformin",
        ["metformin"],
        ["S63", "S67"],
        numbers=[{"value": "1000", "unit": "mg"}],
    ),
    _fact("E1-F6", "medication", "medication:aspirin", ["aspirin"], ["S21"]),
    # The ledger's key term for "I will order a lipid profile and an HbA1c" — a word naming nothing.
    _fact("E1-F10", "order", "order:will", ["will"], ["S42"]),
]


def _plan(facts: list[dict[str, Any]] | None = None) -> NotePlanV1:
    raw = json.loads(json.dumps(_BASE))
    blocks = [
        (
            "pre_summary",
            "pre_summary",
            "History (not this consultation) — Pre-Summary",
            PRE_SUMMARY,
        ),
        ("encounter_1", "encounter_transcript", "Encounter 1 — cited segments", ENCOUNTER_1),
        ("ledger_1", "encounter_ledger", "Encounter 1 fact ledger", LEDGER_1),
        ("encounter_3", "encounter_transcript", "Encounter 3 transcript (revisit)", ENCOUNTER_3),
        ("today", "encounter_ledger", "Today — authoritative", TODAY),
    ]
    raw["blocks"] = [
        {"key": key, "role": role, "label": label, "content": content, "tokens": 10}
        for key, role, label, content in blocks
    ]
    raw["headings"] = [{"key": key, "title": title} for key, title in TITLES.items()]
    raw["calls"] = [
        {
            "callId": "c1",
            "sectionKeys": list(TITLES),
            "directive": "Write all sections.",
            "maxTokens": 1792,
            "promptTokens": 3000,
        }
    ]
    labels = ["S7", "S9", "S17", "S18", "S20", "S21", "S33", "S42", "S61", "S63", "S67"]
    raw["coverage"] = {
        "criticalFacts": FACTS if facts is None else facts,
        "sourceIds": {label: {"id": f"id-{label}", "v": 1, "kind": "segment"} for label in labels},
    }
    return NotePlanV1.model_validate(raw)


PLAN = _plan()
COMPLETE = {
    "treatment_history_response": (
        "Metformin increased to 1000mg/d/ -twice daily [S63, S67]. Patient is starting Aspirin "
        "75mg once daily [S21]. Allergic to penicillin [S7]."
    ),
    "investigations_compared": (
        "I am going to order an ECG, a troponin test [S18]. A lipid profile and an HbA1c were "
        "ordered [S18]."
    ),
    "plan_of_care_current": "Continue Metformin 1000mg/d/ -twice daily [S63].",
}


def _gaps(sections: dict[str, str], plan: NotePlanV1 = PLAN) -> list[tuple[str, str | None, str]]:
    result = check_coverage(plan, sections, {})
    return [(g.kind, g.section_key, g.detail) for g in result.gaps]


def test_the_baseline_note_is_complete() -> None:
    assert _gaps(COMPLETE) == []


# --- W7L-1 ---------------------------------------------------------------------------------------


def test_a_dose_written_with_a_trailing_slash_or_dash_is_read() -> None:
    for text in ("1000mg/ -twice daily", "1000mg/-twice daily", "500mg/bd", "1000mg/d/ -twice"):
        assert extract_numbers(text) == [("1000" if "1000" in text else "500", "mg")], text
    # A concentration or a per-weight dose is not a dose with a trailing slash.
    assert extract_numbers("15 mg/kg") == []
    assert extract_numbers("glucose 110 mg/dl") == [("110", "mg/dl")]


def test_citing_a_superseded_fact_reads_the_fact_that_superseded_it() -> None:
    sections = {
        **COMPLETE,
        # As live: nothing else in the section cites the 1000 mg lines.
        "treatment_history_response": (
            "The patient is also taking Metformin 500 milligrams twice daily [S9, S33] "
            "(previously increased to 1000mg/d/ -twice daily) [E1-F2 dose_change]. Patient is "
            "starting Aspirin 75mg once daily [S21]. Allergic to penicillin [S7]."
        ),
    }

    assert [g for g in _gaps(sections) if g[0] == "number_mismatch"] == []


# --- W7L-2 ---------------------------------------------------------------------------------------


def test_a_dose_the_sentence_calls_superseded_is_not_stated_as_current() -> None:
    sections = {
        **COMPLETE,
        "treatment_history_response": (
            "Patient takes Metformin 500 milligrams twice daily for diabetes [S9] "
            "(superseded by E3-F2). Patient is starting Aspirin 75mg once daily [S21]. "
            "Allergic to penicillin [S7]."
        ),
    }

    assert [g for g in _gaps(sections) if g[0] == "ungrounded"] == []


def test_the_same_dose_stated_as_current_is_still_a_gap() -> None:
    sections = {
        **COMPLETE,
        "treatment_history_response": (
            COMPLETE["treatment_history_response"]
            + " Patient takes Metformin 500 milligrams twice daily for diabetes [S9]."
        ),
    }

    assert [g[2] for g in _gaps(sections) if g[0] == "ungrounded"] == [
        "Treatment History & Response states metformin 500 mg as current; this visit changed it "
        "to 1000 mg [S63 E3, S67 E3]."
    ]


def test_a_medication_list_followed_by_the_change_in_the_same_section_is_not_a_gap() -> None:
    sections = {
        **COMPLETE,
        "treatment_history_response": (
            "Medications include Metformin 500 milligrams twice daily [S9, S33] and Aspirin 75mg "
            "once daily [S21]. Metformin was increased to 1000mg/d/ -twice daily [S63]. Allergic "
            "to penicillin [S7]."
        ),
    }

    assert [g for g in _gaps(sections) if g[0] == "ungrounded"] == []


def test_a_superseded_annotation_never_reaches_the_stored_note() -> None:
    text = coverage.cite_segment_labels_only(
        PLAN,
        "Patient takes Metformin 500 milligrams twice daily [S9] (superseded by E3-F2). "
        "Aspirin 75mg once daily (E1-F6). Statin 40mg at night (E1-F7 medication).",
    )

    assert text == (
        "Patient takes Metformin 500 milligrams twice daily [S9 E1] (superseded). "
        "Aspirin 75mg once daily. Statin 40mg at night."
    )


# --- W7L-3 ---------------------------------------------------------------------------------------


def test_a_fact_whose_key_term_names_nothing_is_read_from_its_ledger_statement() -> None:
    # The note names the ordered tests but cites another line for them: still present.
    assert [g for g in _gaps(COMPLETE) if g[0] == "missing_fact"] == []


def test_the_gap_for_such_a_fact_names_its_statement_not_the_junk_word() -> None:
    sections = {**COMPLETE, "investigations_compared": "I am going to order an ECG [S18]."}

    assert [g[2] for g in _gaps(sections) if g[0] == "missing_fact"] == [
        "order fact is not stated in the note: lipid profile HbA1c."
    ]


def test_a_fact_with_no_meaningful_anchor_or_statement_is_not_a_gap() -> None:
    facts = [*FACTS, _fact("E3-F9", "order", "order:perform", ["perform"], ["S99"])]
    sections = {**COMPLETE, "investigations_compared": "I am going to order an ECG [S18]."}

    details = [g[2] for g in _gaps(sections, _plan(facts)) if g[0] == "missing_fact"]
    assert not any("perform" in d for d in details)


# --- Z1-4 ----------------------------------------------------------------------------------------


def test_the_stored_note_cites_segment_labels_only() -> None:
    text = coverage.cite_segment_labels_only(
        PLAN,
        "Chest tightness better [Encounter 1]. BP 152/94 mmHg [Encounter 1, Today]. "
        "Penicillin allergy [Today]. Rosuvastatin 20mg [PRE-SUMMARY]. "
        "Rosuvastatin 20mg [PRE-SUMMARY, PREVIOUS VISITS]. Rosuvastatin [Pre-Summary]. "
        "Ex-smoker [PERSONAL HISTORY]. Aspirin and a statin started [S21, E1-F6, E1-F7]. "
        "Metformin 1000 mg [E3-F2 dose_change]. Pulse 88 [S17 E1]. Prepared by [NAME] [ID]. "
        "Mild pain [sic] today. See [Personal History](notes).",
    )

    assert text == (
        "Chest tightness better. BP 152/94 mmHg. "
        "Penicillin allergy. Rosuvastatin 20mg. "
        "Rosuvastatin 20mg. Rosuvastatin. "
        "Ex-smoker. Aspirin and a statin started [S21 E1]. "
        "Metformin 1000 mg [S63 E3, S67 E3]. Pulse 88 [S17 E1]. Prepared by [NAME] [ID]. "
        "Mild pain [sic] today. See [Personal History](notes)."
    )


def test_an_invented_upper_case_name_is_stripped_and_reported() -> None:
    text, removed = coverage.strip_unknown_citations(PLAN, "Ex-smoker [PERSONAL HISTORY].")

    assert (text, removed) == ("Ex-smoker.", ["PERSONAL HISTORY"])


class _Scripted:
    def __init__(self, *answers: str) -> None:
        self.answers = list(answers)

    async def __call__(self, request: NoteCallRequest) -> NoteCallResult:
        return NoteCallResult(content=self.answers.pop(0))


def _answer(sections: dict[str, str]) -> str:
    note = "\n\n".join(f"## {TITLES[key]}\n{text}" for key, text in sections.items())
    return json.dumps({"case_note": note, "redactions": [], "sources": []})


async def test_the_executor_stores_segment_labels_only() -> None:
    sections = {
        **COMPLETE,
        "plan_of_care_current": (
            "Continue Metformin 1000mg/d/ -twice daily [S63, E3-F2]. Review [Encounter 1, Today]."
        ),
    }
    answer = _answer(sections)
    execution = await execute_plan(
        PLAN, system=None, user_prefix="P", generate=_Scripted(answer, answer)
    )

    note = execution.document["case_note"]
    # TASK-1092 gfix — since lane N2 X3 a "Continue" on a drug this visit changed is written as the
    # change (S63 E3 raised metformin to 1000mg), and the dose origin then names the 500 mg it came
    # from (S9 E1). What this case pins is unchanged: the stored note keeps segment labels only.
    assert (
        "Metformin increased from 500 mg to 1000mg/d/ -twice daily [S63 E3, S67 E3, S9 E1]. Review."
        in note
    )
    assert "E3-F2" not in note and "Today]" not in note
