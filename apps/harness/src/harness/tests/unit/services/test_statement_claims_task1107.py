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


# ---------------------------------------------------------------------------------------------
# TASK-1107 lane E2 — review findings 2, 4 and 5.
# ---------------------------------------------------------------------------------------------


def test_the_section_not_generated_marker_is_never_judged() -> None:
    from harness.services.note_plan.executor import SECTION_NOT_GENERATED_MARKER

    note = (
        "## Assessment\nViral upper respiratory infection.\n\n"
        f"## Plan\n{SECTION_NOT_GENERATED_MARKER}\n"
    )

    assert _texts(build_statement_claims(note)) == ["Viral upper respiratory infection."]


def test_common_clinical_abbreviations_do_not_end_a_statement() -> None:
    note = (
        "## Plan\n"
        "Reviewed by Dr. Menon in clinic. "
        "Pain relief, e.g. Paracetamol 1 g as needed. "
        "Temperature 38.5 C on arrival. "
        "Wound approx. 3 cm long. "
        "Ibuprofen vs. Naproxen was discussed. "
        "Metformin 500 mg b.d. (with meals). "
        "Amlodipine 5 mg o.d. Review in two weeks."
    )

    assert _texts(build_statement_claims(note)) == [
        "Reviewed by Dr. Menon in clinic.",
        "Pain relief, e.g. Paracetamol 1 g as needed.",
        "Temperature 38.5 C on arrival.",
        "Wound approx. 3 cm long.",
        "Ibuprofen vs. Naproxen was discussed.",
        "Metformin 500 mg b.d. (with meals).",
        # A dosing abbreviation before a capitalised word ends the sentence.
        "Amlodipine 5 mg o.d.",
        "Review in two weeks.",
    ]


def test_statements_carry_the_template_section_key_when_headings_are_known() -> None:
    note = (
        "## History of Present Illness\nDry cough for two weeks.\n\n"
        "## Plan of Care\nStart salbutamol inhaler as needed.\n\n"
        "## Unlisted Heading\nSeen with a relative today."
    )
    headings = [("hpi", "History of Present Illness"), ("plan_of_care", "Plan of care")]

    claims = build_statement_claims(note, headings=headings)

    assert [c.get("sectionKey") for c in claims] == ["hpi", "plan_of_care", None]
    # The display title is unchanged.
    assert claims[0]["section"] == "History of Present Illness"


def test_feed_labels_name_only_configured_or_soap_sections() -> None:
    from harness.services.provenance import statement_feed_labels

    note = (
        "## Plan\nStart salbutamol inhaler as needed. Review in two weeks.\n\n"
        "## Mr Kumar's concerns\nWorried about the inhaler cost."
    )

    labels = statement_feed_labels(build_statement_claims(note))

    # A model-written heading may carry PHI, so it never reaches the feed.
    assert labels == {
        "stmt-1": "Plan · statement 1",
        "stmt-2": "Plan · statement 2",
        "stmt-3": "Statement 3",
    }


def test_without_headings_no_section_key_is_invented() -> None:
    claims = build_statement_claims("## Plan\nStart salbutamol inhaler as needed.")

    assert "sectionKey" not in claims[0]
