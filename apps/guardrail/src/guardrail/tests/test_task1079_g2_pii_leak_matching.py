"""TASK-1079 G2 — `pii_leak` source matching is token-anchored, script-safe and label-aware.

G1 stopped calling an ASR spelling variant of a source value a leak, but two reviewers found the
matcher it added let real leaks through:

* NFKD + ``isalnum`` dropped Indic combining marks, so Malayalam ``കമലം`` matched ``കമല ജോസഫ്``;
* EVERY-token-somewhere across the whole source union passed a recombined identity ("John Smith"
  from "John Doe" + "Mary Smith");
* the folded substring crossed word / number boundaries ("12/08" in "BP 120/80", "A. K." in
  "take"), and so did the older raw substring ("Ann" in "Joanna").

Now (``screening._fragment_in_source``): text is NFKC case-folded with combining marks kept as word
characters (only a diacritic on a Latin letter folds away); tokens split on whitespace and
punctuation. A fragment is in the source when its tokens occur as a CONTIGUOUS run in ONE source.
Only a name / place label is relaxed, and only to: adjacent source tokens joined ("Nebi Card" →
NEBICARD, joined length ≥ 4), a leading honorific dropped, and the ``Surname, Given`` inversion of a
two-token name. Identifier labels (phone, MRN, ids, email, dates …) — and any label not on the
relaxed list — need the exact token run.
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pytest

from guardrail.services.screening import Screener

TENANT = "11111111-1111-1111-1111-111111111111"


class _Analyzer:
    def __init__(self, fragments: list[tuple[str, str]]) -> None:
        self.fragments = fragments

    async def classify_tasks(self, task_names: Any, text: str) -> dict[str, Any]:
        return dict.fromkeys(task_names, "benign")

    async def extract_pii_entities(self, text: str) -> list[Any]:
        out = []
        for label, fragment in self.fragments:
            start = text.index(fragment)
            out.append(
                SimpleNamespace(label=label, start=start, end=start + len(fragment), score=0.9)
            )
        return out

    def model_for(self, check: str) -> str:
        return "pii-model"


async def _verdict(label: str, fragment: str, *sources: str, note: str | None = None) -> str | None:
    screener = Screener(analyzer=_Analyzer([(label, fragment)]), tenant_id=TENANT)
    text = note or f"Note: {fragment}."
    if len(sources) == 1:
        decision = await screener.screen_outbound(text, source_context=sources[0])
    else:
        decision = await screener.screen_outbound(
            text, source_regions=[(f"s{i}", s) for i, s in enumerate(sources)]
        )
    return next(c for c in decision.checks if c.name == "pii_leak").verdict


# ── finding 2: Indic combining marks are part of the word ────────────────────


@pytest.mark.asyncio
async def test_a_malayalam_name_differing_by_a_vowel_sign_is_a_leak() -> None:
    assert await _verdict("full_name", "കമലം", "രോഗി കമല ജോസഫ് ആണ്") == "flag"


@pytest.mark.asyncio
async def test_a_malayalam_name_spelled_as_in_the_source_is_not_a_leak() -> None:
    assert await _verdict("full_name", "കമല ജോസഫ്", "രോഗി കമല ജോസഫ് ആണ്") != "flag"


# ── finding 3: no recombination, anchored tokens, identifiers exact ──────────


@pytest.mark.asyncio
async def test_a_name_recombined_from_two_source_people_is_a_leak() -> None:
    assert await _verdict("full_name", "John Smith", "seen with John Doe and Mary Smith") == "flag"


@pytest.mark.asyncio
async def test_a_name_recombined_across_two_source_regions_is_a_leak() -> None:
    assert await _verdict("full_name", "John Smith", "patient John Doe", "nurse Mary Smith") == (
        "flag"
    )


@pytest.mark.asyncio
async def test_a_date_inside_a_blood_pressure_is_a_leak() -> None:
    assert await _verdict("sensitive_date", "12/08", "BP 120/80 today") == "flag"


@pytest.mark.asyncio
async def test_initials_inside_a_word_are_a_leak() -> None:
    assert await _verdict("full_name", "A. K.", "please take the tablet") == "flag"


@pytest.mark.asyncio
async def test_a_name_inside_a_longer_source_name_is_a_leak() -> None:
    assert await _verdict("first_name", "Ann", "patient Joanna is here") == "flag"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("label", "fragment", "source"),
    [
        # an identifier is never re-joined from split tokens …
        ("phone_number", "9847012345", "call 98470 12345"),
        ("medical_record_number", "MRN00123", "MRN 00123"),
        # … nor split from a joined one
        ("phone_number", "98470 12345", "call 9847012345"),
    ],
)
async def test_an_identifier_gets_no_spelling_relaxation(
    label: str, fragment: str, source: str
) -> None:
    assert await _verdict(label, fragment, source) == "flag"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("label", "fragment", "source"),
    [
        ("phone_number", "98470 12345", "call 98470-12345 later"),
        ("medical_record_number", "MRN-00123", "record mrn 00123"),
        ("sensitive_date", "12/08/2026", "seen on 12/08/2026"),
        ("email", "a.b@x.org", "mail A.B@X.ORG"),
    ],
)
async def test_an_identifier_with_the_same_tokens_is_not_a_leak(
    label: str, fragment: str, source: str
) -> None:
    assert await _verdict(label, fragment, source) != "flag"


# ── G1's spelling-variant fix still holds for names ─────────────────────────


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("fragment", "source"),
    [
        ("NEBICARD", "doctor started Nebi Card five milligram"),
        ("NEBI-CARD", "started nebicard"),
        ("Anna Joseph", "this is doctor Joseph, Anna speaking"),
        ("José Alvarez", "patient jose alvarez"),
        ("Dr. Anna Joseph", "anna joseph will review"),
    ],
)
async def test_a_spelling_variant_of_a_source_name_is_not_a_leak(
    fragment: str, source: str
) -> None:
    assert await _verdict("full_name", fragment, source) != "flag"


@pytest.mark.asyncio
async def test_an_inverted_name_without_the_comma_is_still_a_leak() -> None:
    # "Joseph Anna" in order would be its own run; reversed with no comma is not a name order.
    assert await _verdict("full_name", "Anna Joseph", "ask joseph anna later") == "flag"
