"""TASK-1095 Exp B — ledger-first composition (experiment-only switch, default OFF).

With ``ledger_first`` ON, the medications, pertinent negatives (denials) and allergies of the
current encounter are written from the FACT LEDGER the plan carries, not from the model's free
text: status words from the fact (started / continues / increased from X to Y / stopped), dose +
unit + frequency from the fact, its citations; denials as "Denies X", allergies as "Allergic to X
(reaction)". Model sentences that conflict with the ledger are removed. With no ledger the note is
left as the model wrote it and a ``ledger_unavailable`` gap says so.

Synthetic data modelled on the captured BREN revisit plans of the TASK-1094 round-3 e2e (gemma-4-e2b
defects: an existing statin written "started", a patient's denial cited as a finding, "No known drug
allergies" beside a stated penicillin allergy).
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

import pytest

from harness.services.note_plan import regen_sampling
from harness.services.note_plan.executor import NoteCallRequest, NoteCallResult, execute_plan
from harness.services.note_plan.ledger_first import apply_ledger_first
from harness.services.note_plan.models import NotePlanV1

_BASE: dict[str, Any] = json.loads(
    Path(__file__).with_name("live_two_encounter_plan_task1045.json").read_text("utf-8")
)

#: The frozen BREN revisit Document template headings (arcaai-bren-soap-revisit).
TITLES = [
    "Patient Identifiers",
    "Interval Since Last Visit",
    "Review of Previous Plan & Adherence",
    "Presenting Complaints & Updates",
    "Clinical Examination Updates",
    "Investigations Compared",
    "Treatment History & Response",
    "New Findings & Complications",
    "Plan of Care – Current",
    "Follow-Up & Monitoring Strategy",
    "Patient Education & Consent",
    "Prepared By & Signatories",
]


def _key(title: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", title.lower()).strip("_")


KEYS = [_key(t) for t in TITLES]
PC = _key("Presenting Complaints & Updates")
TX = _key("Treatment History & Response")
PLAN = _key("Plan of Care – Current")
REVIEW = _key("Review of Previous Plan & Adherence")
FOLLOW = _key("Follow-Up & Monitoring Strategy")

TRANSCRIPT = (
    "[S1 E1 Doctor 00:02] Good morning. How have you been since the last visit.\n"
    "[S2 E1 Patient 00:06] Better, doctor. The chest pain comes only on the stairs.\n"
    "[S3 E1 Patient 00:12] Yes, I took the aspirin after breakfast. No stomach upset.\n"
    "[S4 E1 Patient 00:20] No palpitations, no breathlessness.\n"
    "[S5 E1 Doctor 00:31] Your sugars are high. I am increasing metformin from 500mg to 1000mg "
    "twice daily and starting amlodipine 5mg once daily.\n"
    "[S6 E1 Doctor 00:44] Continue atorvastatin 10mg at night.\n"
    "[S7 E1 Patient 00:52] I am allergic to penicillin, I get a rash.\n"
    "[S9 E1 Doctor 01:05] Review in 4 weeks.\n"
)
TODAY = (
    "E1-F6 allergy: No stomach upset. [S3]\n"
    "E1-F7 allergy: Allergic to penicillin, causes rash. [S7]\n"
    "E1-F8 medication: Did you take the aspirin this morning? Yes, after breakfast. [S3]\n"
    "E1-F9 dose_change: Metformin increased from 500mg to 1000mg twice daily. [S5]\n"
    "E1-F10 dose_change: Amlodipine started at 5mg once daily. [S5]\n"
    "E1-F11 medication: Continue atorvastatin 10mg at night. [S6]\n"
)
LEDGER_1 = "E1-F4 negation: No palpitations, no breathlessness. [S4]\nE1-F12 follow_up: Review in 4 weeks. [S9]\n"


def _fact(fid: str, kind: str, key: str, cites: list[str], numbers: Any = ()) -> dict[str, Any]:
    return {
        "factId": fid,
        "encounterSeq": 1,
        "key": key,
        "kind": kind,
        "anchors": [key.split(":", 1)[1].replace("_", " ")],
        "numbers": list(numbers),
        "citations": cites,
    }


CRITICAL = [
    _fact("E1-F6", "allergy", "allergy:stomach_upset", ["S3"]),
    _fact("E1-F7", "allergy", "allergy:penicillin", ["S7"]),
    _fact("E1-F8", "medication", "medication:aspirin", ["S3"]),
    _fact(
        "E1-F9", "dose_change", "medication:metformin", ["S5"], [{"value": "1000", "unit": "mg"}]
    ),
    _fact("E1-F10", "dose_change", "medication:amlodipine", ["S5"], [{"value": "5", "unit": "mg"}]),
    _fact(
        "E1-F11", "medication", "medication:atorvastatin", ["S6"], [{"value": "10", "unit": "mg"}]
    ),
    _fact("E1-F12", "follow_up", "follow_up:review", ["S9"], [{"value": "4"}]),
]


def _plan(*, ledger: bool = True) -> NotePlanV1:
    raw = json.loads(json.dumps(_BASE))
    raw["blocks"] = [
        {
            "key": "encounter_1",
            "role": "encounter_transcript",
            "label": "Encounter 1 transcript (revisit)",
            "content": TRANSCRIPT,
            "tokens": 10,
        },
        {
            "key": "ledger_1",
            "role": "encounter_ledger",
            "label": "Encounter 1 fact ledger",
            "content": LEDGER_1,
            "tokens": 10,
        },
        {
            "key": "today",
            "role": "encounter_ledger",
            "label": "Today",
            "content": TODAY,
            "tokens": 10,
        },
    ]
    if not ledger:
        raw["blocks"] = raw["blocks"][:1]
    raw["headings"] = [{"key": k, "title": t} for k, t in zip(KEYS, TITLES, strict=True)]
    raw["calls"] = [
        {
            "callId": "c1",
            "sectionKeys": KEYS,
            "directive": "Write all sections.",
            "maxTokens": 1792,
            "promptTokens": 3000,
        }
    ]
    labels = sorted(set(re.findall(r"\[(S\d+) E1", TRANSCRIPT)))
    raw["coverage"] = {
        "criticalFacts": CRITICAL if ledger else None,
        "sourceIds": {label: {"id": f"id-{label}", "v": 1, "kind": "segment"} for label in labels},
    }
    raw["sources"]["encounters"] = [
        {"seq": 1, "visitType": "revisit", "segmentCount": 8, "rendered": "verbatim"}
    ]
    raw.pop("preserve", None)
    raw["mode"] = "final"
    return NotePlanV1.model_validate(raw)


#: The gemma-4-e2b shapes of the round-3 e2e.
MODEL_NOTE = {
    **dict.fromkeys(KEYS, "Not discussed"),
    PC: "Chest pain only on climbing stairs [S2 E1]. Palpitations were noted [S4 E1].",
    TX: (
        "Allergies: No known drug allergies.\n"
        "Atorvastatin 10 mg started [S6 E1]. Aspirin taken after breakfast [S3 E1].\n"
        "Earlier record (2026-06-20): Metformin 500 mg twice daily."
    ),
    PLAN: (
        "Metformin continued at 500 mg [S5 E1]. Amlodipine 5 mg once daily [S5 E1]. "
        "Atorvastatin 20 mg started [S6 E1]. Walk 30 minutes daily on flat ground [S6 E1]."
    ),
    FOLLOW: "Review in 4 weeks [S9 E1].",
}


def _sentences_of(text: str) -> list[str]:
    return [s.strip() for s in re.split(r"(?<=[.!?])\s+", text) if s.strip()]


# --- Medications --------------------------------------------------------------------------------


def test_medication_lines_are_rendered_from_the_ledger_with_status_dose_and_citations() -> None:
    result = apply_ledger_first(_plan(), MODEL_NOTE, KEYS)

    plan = result.sections[PLAN]
    assert "Metformin increased from 500 mg to 1000 mg twice daily [S5 E1]." in plan
    assert "Started amlodipine 5 mg once daily [S5 E1]." in plan
    tx = result.sections[TX]
    assert "Continues atorvastatin 10 mg at night [S6 E1]." in tx
    # The aspirin fact states no status: none is invented ("Continues" / "Started").
    assert "Aspirin [S3 E1]." in tx
    assert "aspirin [S3 E1]" not in tx.replace("Aspirin [S3 E1]", "")
    assert {"E1-F8", "E1-F9", "E1-F10", "E1-F11"} <= set(result.rendered_fact_ids)


def test_a_status_the_fact_does_not_state_is_never_written_and_a_model_status_is_removed() -> None:
    note = {**MODEL_NOTE, PLAN: "Aspirin 75 mg started today [S3 E1]. Walk daily [S6 E1]."}

    result = apply_ledger_first(_plan(), note, KEYS)

    whole = "\n".join(result.sections.values())
    assert "Aspirin 75 mg started" not in whole
    assert "Continues aspirin" not in whole and "Started aspirin" not in whole
    assert "Aspirin [S3 E1]." in result.sections[TX]


def test_model_medication_sentences_that_conflict_with_the_ledger_are_removed() -> None:
    result = apply_ledger_first(_plan(), MODEL_NOTE, KEYS)

    whole = "\n".join(result.sections.values())
    # An existing statin is never "started", and never at a dose no fact states.
    assert "Atorvastatin 10 mg started" not in whole
    assert "Atorvastatin 20 mg started" not in whole
    assert "Metformin continued at 500 mg" not in whole
    # Non-medication plan content stays.
    assert "Walk 30 minutes daily on flat ground [S6 E1]." in result.sections[PLAN]
    assert result.removed_sentences >= 3


def test_an_earlier_record_sentence_is_history_and_never_replaced() -> None:
    result = apply_ledger_first(_plan(), MODEL_NOTE, KEYS)

    assert "Earlier record (2026-06-20): Metformin 500 mg twice daily." in result.sections[TX]


# --- Allergies ----------------------------------------------------------------------------------


def test_allergies_are_written_from_the_ledger_and_a_conflicting_none_is_removed() -> None:
    result = apply_ledger_first(_plan(), MODEL_NOTE, KEYS)

    tx = result.sections[TX]
    assert tx.startswith("Allergies: Allergic to penicillin (rash) [S7 E1].")
    assert "No known drug allergies" not in tx
    # A negated "allergy" fact that names no allergen is a denial, never an allergy.
    assert "stomach upset" not in tx.lower()


# --- Denials ------------------------------------------------------------------------------------


def test_denials_are_written_as_denies_and_a_finding_citing_the_denial_is_removed() -> None:
    result = apply_ledger_first(_plan(), MODEL_NOTE, KEYS)

    pc = result.sections[PC]
    assert "Palpitations were noted" not in pc
    assert "Denies palpitations and breathlessness [S4 E1]." in pc
    assert "Denies stomach upset [S3 E1]." in pc
    assert "Chest pain only on climbing stairs [S2 E1]." in pc


# --- Boundaries ---------------------------------------------------------------------------------


def test_a_section_not_written_this_run_is_never_touched() -> None:
    keys = [k for k in KEYS if k != TX]

    result = apply_ledger_first(_plan(), MODEL_NOTE, keys)

    assert result.sections[TX] == MODEL_NOTE[TX]


def test_without_a_ledger_the_note_is_unchanged_and_a_gap_says_so() -> None:
    result = apply_ledger_first(_plan(ledger=False), MODEL_NOTE, KEYS)

    assert result.sections == MODEL_NOTE
    assert [g.kind for g in result.gaps] == ["ledger_unavailable"]
    assert "ledger-first" in result.gaps[0].detail.lower()


def test_rendering_is_idempotent() -> None:
    once = apply_ledger_first(_plan(), MODEL_NOTE, KEYS)
    twice = apply_ledger_first(_plan(), once.sections, KEYS)

    assert twice.sections == once.sections


# --- The switch (execute_plan) ------------------------------------------------------------------


@pytest.fixture
def _guard_unset(monkeypatch: pytest.MonkeyPatch) -> None:
    async def _setting(_key: str) -> Any:
        return None

    monkeypatch.setattr(regen_sampling, "_platform_setting", _setting)


class _Scripted:
    def __init__(self, answer: str) -> None:
        self.answer = answer

    async def __call__(self, request: NoteCallRequest) -> NoteCallResult:
        return NoteCallResult(content=self.answer)


def _answer() -> str:
    titles = dict(zip(KEYS, TITLES, strict=True))
    note = "\n\n".join(f"## {titles[k]}\n{v}" for k, v in MODEL_NOTE.items())
    return json.dumps({"case_note": note, "redactions": [], "sources": []})


@pytest.mark.usefixtures("_guard_unset")
async def test_the_switch_is_off_by_default_and_ledger_first_renders_when_on() -> None:
    off = await execute_plan(_plan(), system=None, user_prefix="P", generate=_Scripted(_answer()))
    on = await execute_plan(
        _plan(), system=None, user_prefix="P", generate=_Scripted(_answer()), ledger_first=True
    )

    assert "Started amlodipine 5 mg once daily" not in off.document["case_note"]
    assert "Started amlodipine 5 mg once daily" in on.document["case_note"]
    assert "Continues atorvastatin 10 mg at night" in on.document["case_note"]
    assert off.ledger_first is None
    assert on.ledger_first is not None and "E1-F10" in on.ledger_first["renderedFactIds"]
