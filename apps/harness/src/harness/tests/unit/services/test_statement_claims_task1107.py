"""TASK-1107 OD-4 — groundedness claims are SENTENCE-level statements of the note.

``build_statement_claims`` splits the generated note's sections into sentences /
bullets, skips the ``Not discussed`` marker, strips citation labels and markers, and
drops fragments too short to assert anything. ``build_citations_map`` (the NER-span
claims the OTHER consumers read) is untouched.
"""

from __future__ import annotations

import json

from harness.services.provenance import build_statement_claims

_MARKDOWN_NOTE = """Ok.
## History of Present Illness
Patient reports a dry cough for two weeks [S3 E1]. No fever was reported [S4 E1].

## Medications
- Started metformin 500 mg twice daily [[seg:abc]]
- Aspirin

## Allergies
Not discussed

**Plan:** Review in four weeks. Repeat HbA1c.
"""


def _texts(claims: list[dict]) -> list[str]:
    return [c["text"] for c in claims]


def test_markdown_sections_become_sentence_claims() -> None:
    claims = build_statement_claims(_MARKDOWN_NOTE)

    assert _texts(claims) == [
        "Patient reports a dry cough for two weeks.",
        "No fever was reported.",
        "Started metformin 500 mg twice daily",
        "Medications: Aspirin",
        "Review in four weeks.",
        "Plan: Repeat HbA1c.",
    ]
    assert [c["id"] for c in claims] == [f"stmt-{n}" for n in range(1, 7)]
    assert claims[0]["section"] == "History of Present Illness"
    assert claims[-1]["section"] == "Plan"


def test_marker_and_single_token_fragments_are_never_claims() -> None:
    texts = _texts(build_statement_claims(_MARKDOWN_NOTE))

    assert not any("not discussed" in t.lower() for t in texts)
    assert all(len(t.split()) >= 2 for t in texts)
    assert not any("[S" in t or "[[" in t for t in texts)


def test_json_note_sections_are_split_into_sentences() -> None:
    note = json.dumps(
        {
            "subjective": "Cough for two weeks. Worse at night.",
            "assessment": "Not discussed.",
            "plan": ["Start salbutamol inhaler as needed.", "-"],
        }
    )

    claims = build_statement_claims(note)

    assert _texts(claims) == [
        "Cough for two weeks.",
        "Worse at night.",
        "Start salbutamol inhaler as needed.",
    ]
    assert [c["section"] for c in claims] == ["subjective", "subjective", "plan"]


def test_prose_without_headings_is_split_and_duplicates_judged_once() -> None:
    claims = build_statement_claims(
        "Started metformin today. Cough is better. Started metformin today."
    )

    assert _texts(claims) == ["Started metformin today.", "Cough is better."]
    assert all(c["section"] == "" and c["evidence"] == [] for c in claims)


def test_empty_note_has_no_claims() -> None:
    assert build_statement_claims("") == []
    assert build_statement_claims("Not discussed") == []
