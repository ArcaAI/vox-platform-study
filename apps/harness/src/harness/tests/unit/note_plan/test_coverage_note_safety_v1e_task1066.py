"""Note-safety checks on the live three-encounter verify run (V1e, consultation 01a134a7…).

Three defects the coverage report got wrong:

* A dose cited by a BLOCK NAME — ``T. NEBICARD 5MG … [pre_summary]`` — was a safety-critical "5 mg
  is not supported by the sources it cites" although the cited block states it: a name never
  resolved to the block it names, so the section cited nothing that could support a number.
* Encounter 3's note listed "Metformin 500 milligrams … Amlodipine 5 milligrams" as the patient's
  REGULAR medications while the Today block says 1000 mg / 10 mg — and no gap said so.
* The model cited ``[Today]``; the 88 bpm it cited stayed unsupported. A bracketed name that no
  input carries is invented: it is taken out of the stored note like an invented fact id, and the
  numbers are checked against what remains (any input when nothing does).

Fixture ``live_note_safety_v1e_task1066.json``: the blocks exactly as the composed finalize
prompts rendered them, the two notes as persisted and the live gap lists. The critical facts and
each section's ``sources`` refs are not in the evidence; they are reconstructed (from the Today
block and the live gaps) so that the checker as it ran live reproduces the live gap list.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from harness.services.note_plan import coverage
from harness.services.note_plan.coverage import check_coverage
from harness.services.note_plan.executor import NoteCallRequest, NoteCallResult, execute_plan
from harness.services.note_plan.models import NotePlanV1

LIVE: dict[str, Any] = json.loads(
    Path(__file__).with_name("live_note_safety_v1e_task1066.json").read_text("utf-8")
)
_BASE: dict[str, Any] = json.loads(
    Path(__file__).with_name("live_two_encounter_plan_task1045.json").read_text("utf-8")
)


def _key(title: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", title.lower()).strip("_")


def _fact(fact_id: str, key: str, kind: str, number: tuple[str, str] | None, *cites: str) -> dict:
    term = key.split(":", 1)[1].replace("_", " ")
    return {
        "factId": fact_id,
        "encounterSeq": int(fact_id[1]),
        "key": key,
        "kind": kind,
        "anchors": [term],
        "numbers": [{"value": number[0], "unit": number[1]}] if number else [],
        "citations": list(cites),
    }


_ALLERGY = _fact("E1-F12", "allergy:penicillin", "allergy", None, "S7", "S31")
_ASPIRIN = _fact("E1-F6", "medication:aspirin", "medication", ("75", "mg"), "S21")
_STATIN = _fact("E1-F7", "medication:statin", "medication", ("40", "mg"), "S21")
#: The Today block's current statements, each encounter (superseded ones are not critical facts).
ENC1_FACTS = [
    _ALLERGY,
    _fact("E1-F5", "medication:continue_metformin", "medication", ("500", "mg"), "S20"),
    _fact("E1-F4", "medication:increase_amlodipine", "dose_change", ("10", "mg"), "S20"),
    _ASPIRIN,
    _STATIN,
]
ENC3_FACTS = [
    _ALLERGY,
    _fact("E3-F3", "medication:metformin", "dose_change", ("1000", "mg"), "S56"),
    _fact("E3-F4", "medication:amlodipine", "dose_change", ("10", "mg"), "S57"),
    _ASPIRIN,
    _STATIN,
]


def _plan(blocks: list[dict[str, str]], titles: list[str], facts: list[dict]) -> NotePlanV1:
    raw = json.loads(json.dumps(_BASE))
    raw["blocks"] = [{**block, "tokens": 10} for block in blocks]
    raw["headings"] = [{"key": _key(title), "title": title} for title in titles]
    raw["calls"] = [
        {
            "callId": "c1",
            "sectionKeys": [_key(title) for title in titles],
            "directive": "Write all sections.",
            "maxTokens": 1792,
            "promptTokens": 3000,
        }
    ]
    labels = {
        m.group(1)
        for block in blocks
        for m in re.finditer(r"^\[([SR]\d+)[\s\]]", block["content"], re.M)
    }
    raw["coverage"] = {
        "criticalFacts": facts,
        "sourceIds": {label: {"id": f"id-{label}", "v": 1, "kind": "segment"} for label in labels},
    }
    return NotePlanV1.model_validate(raw)


ENC1_PLAN = _plan(LIVE["blocksEnc1"], list(LIVE["noteEnc1"]), ENC1_FACTS)
ENC3_PLAN = _plan(LIVE["blocksEnc3"], list(LIVE["noteEnc3"]), ENC3_FACTS)
ENC1 = {_key(title): text for title, text in LIVE["noteEnc1"].items()}
ENC3 = {_key(title): text for title, text in LIVE["noteEnc3"].items()}

#: Each section's ``sources`` refs as the model wrote them (reconstructed — see the module doc).
#: ``[E1-F19 investigations]`` was cited (and stripped) live; the persisted note no longer has it.
ENC1_SOURCES = {
    "past_medical_surgical_history": ["[previous_visits]", "[pre_summary]"],
    "treatment_history": ["[pre_summary]", "[previous_visits]"],
    "investigations": ["[E1-F19 investigations]", "S17 E1"],
    "plan_of_care": ["[E1-F19 investigations]", "E1-F4 dose_change", "E1-F6, E1-F7"],
}
ENC3_SOURCES = {"presenting_complaints_updates": ["S2", "S5", "[Today]"]}


class _Scripted:
    def __init__(self, *answers: str) -> None:
        self.answers = list(answers)
        self.requests: list[NoteCallRequest] = []

    async def __call__(self, request: NoteCallRequest) -> NoteCallResult:
        self.requests.append(request)
        return NoteCallResult(content=self.answers.pop(0))


def _result(plan: NotePlanV1, sections: dict[str, str], sources: dict[str, list[str]]):
    return check_coverage(plan, sections, sources, repair_passes=1)


def _gaps(plan: NotePlanV1, sections: dict[str, str], sources: dict[str, list[str]]):
    return [(g.kind, g.section_key, g.detail) for g in _result(plan, sections, sources).gaps]


# --- Z1-1: a citation naming an input block cites that block -----------------------------------


def test_numbers_cited_by_a_block_name_are_checked_against_that_block() -> None:
    gaps = _gaps(ENC1_PLAN, ENC1, ENC1_SOURCES)

    assert [g for g in gaps if g[0] == "number_mismatch"] == []
    # The two block names resolve; only the invented fact id is still unresolved.
    assert [g[2] for g in gaps] == [
        "Citation [E1-F19 investigations] in Investigations does not resolve.",
        "Citation [E1-F19 investigations] in Plan of Care does not resolve.",
    ]


def test_display_names_and_spellings_of_a_block_resolve_to_it() -> None:
    sections = {
        **ENC1,
        "treatment_history": "T. NEBICARD 5MG: 1-0-1 schedule [Pre-Summary of Medical History].",
        "past_medical_surgical_history": (
            "Carcinoma is very close to the outer inked surface (<1mm) [Previous visits]."
        ),
    }
    sources = {
        "treatment_history": ["Pre-Summary of Medical History"],
        "past_medical_surgical_history": ["previous visit"],
    }
    result = _result(ENC1_PLAN, sections, sources)

    assert result.citations.unresolved == []
    assert [g for g in result.gaps if g.kind == "number_mismatch"] == []


def test_a_number_the_named_block_does_not_state_is_still_unsupported() -> None:
    sections = {**ENC1, "treatment_history": "T. NEBICARD 7.5MG: 1-0-1 schedule [pre_summary]."}
    gaps = _gaps(ENC1_PLAN, sections, {"treatment_history": ["[pre_summary]"]})

    assert ("number_mismatch", "treatment_history") in {(k, s) for k, s, _ in gaps}


def test_an_unknown_block_name_stays_unresolved_and_its_numbers_are_read_against_any_input() -> (
    None
):
    sections = {**ENC1, "treatment_history": "T. NEBICARD 5MG: 1-0-1 schedule [Old Records]."}
    gaps = _gaps(ENC1_PLAN, sections, {"treatment_history": ["[Old Records]"]})

    assert ("unresolved_citation", "treatment_history") in {(k, s) for k, s, _ in gaps}
    assert [g for g in gaps if g[0] == "number_mismatch"] == []


def test_a_block_name_citation_reaches_the_drug_check() -> None:
    # The sentence cites the pre-summary for a drug only the transcript names.
    sections = {**ENC1, "treatment_history": "T. NEBICARD 5MG and aspirin 75 mg [pre_summary]."}
    details = [d for k, _, d in _gaps(ENC1_PLAN, sections, {}) if k == "ungrounded"]

    assert any("aspirin" in d for d in details)
    assert not any("nebicard" in d for d in details)


# --- Z1-8: an invented label -------------------------------------------------------------------


def test_the_live_today_citation_supports_the_pulse_it_cites() -> None:
    gaps = _gaps(ENC3_PLAN, ENC3, ENC3_SOURCES)

    assert [g for g in gaps if g[0] in ("number_mismatch", "unresolved_citation")] == []


def test_a_vital_citing_only_an_invented_name_is_read_against_any_input() -> None:
    sections = {
        **ENC3,
        "presenting_complaints_updates": (
            "Vitals recorded during this consultation were BP 152/94 mmHg and HR 88 bpm "
            "[Clinic Vitals]."
        ),
    }
    gaps = _gaps(ENC3_PLAN, sections, {"presenting_complaints_updates": ["[Clinic Vitals]"]})

    assert [g for g in gaps if g[0] == "number_mismatch"] == []
    assert [g[2] for g in gaps if g[0] == "unresolved_citation"] == [
        "Citation [Clinic Vitals] in Presenting Complaints & Updates does not resolve."
    ]


def test_an_invented_name_is_stripped_from_the_note_and_block_names_kept() -> None:
    text, removed = coverage.strip_unknown_citations(
        ENC1_PLAN,
        "Occasional ethanol consumption [Personal History]. Pulse 88 bpm [Clinic Vitals, S17 E1]. "
        "Father had a heart attack [Pre-Summary of Medical History]. Dose [Today]. "
        "Prepared by [NAME]. Mild pain [sic] today. See [Personal History](notes).",
    )

    assert text == (
        "Occasional ethanol consumption. Pulse 88 bpm [S17 E1]. "
        "Father had a heart attack [Pre-Summary of Medical History]. Dose [Today]. "
        "Prepared by [NAME]. Mild pain [sic] today. See [Personal History](notes)."
    )
    assert removed == ["Personal History", "Clinic Vitals"]


def test_a_stripped_invented_name_is_reported_removed() -> None:
    sections = {**ENC3, "presenting_complaints_updates": "HR 88 bpm [Clinic Vitals]."}
    result = _result(ENC3_PLAN, sections, {"presenting_complaints_updates": ["[Clinic Vitals]"]})
    _, removed = coverage.strip_unknown_citations(
        ENC3_PLAN, sections["presenting_complaints_updates"]
    )
    marked = coverage.mark_stripped_citations(result, removed)

    [gap] = [g for g in marked.gaps if g.kind == "unresolved_citation"]
    assert gap.detail.endswith("does not resolve; it was removed from the note.")


# --- Z1-6: a superseded dose stated as current -------------------------------------------------


def test_a_superseded_dose_listed_as_a_current_medication_is_a_safety_gap() -> None:
    ungrounded = [g for g in _gaps(ENC3_PLAN, ENC3, ENC3_SOURCES) if g[0] == "ungrounded"]

    assert ungrounded == [
        (
            "ungrounded",
            "treatment_history_response",
            "Treatment History & Response states metformin 500 mg as current; this visit "
            "changed it to 1000 mg [S56 E3].",
        ),
        (
            "ungrounded",
            "treatment_history_response",
            "Treatment History & Response states amlodipine 5 mg as current; this visit "
            "changed it to 10 mg [S57 E3].",
        ),
    ]


def test_the_live_encounter_three_report() -> None:
    gaps = _gaps(ENC3_PLAN, ENC3, ENC3_SOURCES)

    assert [(k, s) for k, s, _ in gaps] == [
        ("ungrounded", "treatment_history_response"),
        ("ungrounded", "treatment_history_response"),
    ]


def test_a_superseded_dose_is_a_gap_even_when_the_note_states_the_current_one_elsewhere() -> None:
    # The live note states 1000 mg in two other sections; the stale line is still a gap.
    assert "1000mg/d" in ENC3["plan_of_care_current"]
    details = [d for k, _, d in _gaps(ENC3_PLAN, ENC3, ENC3_SOURCES) if k == "ungrounded"]

    assert any("metformin 500 mg as current" in d for d in details)


def test_a_dose_stated_as_history_or_as_the_change_is_not_a_gap() -> None:
    sections = {
        **ENC3,
        "treatment_history_response": (
            "Previously on Metformin 500 milligrams twice daily [S33]. "
            "Metformin 500 mg was increased to 1000 mg twice daily [S56]. "
            "Amlodipine 10mg once daily, increased from 5mg [S57]. "
            "T. AMLODIPINE 5MG 0-0-1 [previous_visits]."
        ),
    }
    details = [d for k, _, d in _gaps(ENC3_PLAN, sections, ENC3_SOURCES) if k == "ungrounded"]

    assert details == []


def test_the_current_doses_are_not_a_gap() -> None:
    # Encounter 1's note states this visit's doses: metformin 500 mg is still current there.
    details = [d for k, _, d in _gaps(ENC1_PLAN, ENC1, ENC1_SOURCES) if k == "ungrounded"]

    assert details == []


async def test_the_executor_stores_the_note_without_an_invented_name() -> None:
    sections = {
        **ENC3,
        "presenting_complaints_updates": "Vitals recorded today: HR 88 bpm [Clinic Vitals].",
        "treatment_history_response": "Metformin 1000mg/d twice daily [S56].",
    }
    titles = {_key(title): title for title in LIVE["noteEnc3"]}
    answer = json.dumps(
        {
            "case_note": "\n\n".join(f"## {titles[k]}\n{v}" for k, v in sections.items()),
            "redactions": [],
            "sources": [
                {"sectionKey": "presenting_complaints_updates", "refs": ["[Clinic Vitals]"]}
            ],
        }
    )
    generate = _Scripted(answer, answer)

    execution = await execute_plan(ENC3_PLAN, system=None, user_prefix="P", generate=generate)

    note = execution.document["case_note"]
    assert "Clinic Vitals" not in note
    # TASK-1077 — the post-pass now cites the uncited reading with the source it was read off
    # ([S17 E1]) and labels it as the earlier encounter's; the invented name is still gone.
    assert "Vitals recorded today: HR 88 bpm [S17 E1].\n" in note
    # TASK-1078 — the post-pass now strips the echoed "<Title>:" lead, so the section's unstated
    # negative ("No new complications were explicitly documented …") is seen and removed too.
    assert [(gap.kind, gap.detail) for gap in execution.coverage.gaps] == [
        (
            "unresolved_citation",
            "Citation [Clinic Vitals] in Presenting Complaints & Updates does not resolve; it was "
            "removed from the note.",
        ),
        (
            "ungrounded",
            'New Findings & Complications: "No new complications were explicitly documented in '
            'this consultation." is stated by no transcript line or earlier record; it was removed.',
        ),
    ]
