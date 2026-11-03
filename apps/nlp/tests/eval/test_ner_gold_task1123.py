"""TASK-1123 AC-5, AC-8, AC-10, AC-11, AC-12 — scored on the labelled set, offline.

The set holds the recorded model spans from TASK-1118 (15-ner-direct.json), labelled blind by two
independent readers (see the fixture's `_note`). Rules were tuned on `dev` and frozen before `heldout`
was scored. All text is synthetic: these numbers do not prove accuracy on real clinical speech.

Ticket thresholds the rules reach are asserted as thresholds. AC-8 lab-value precision and recall and
AC-12 were NOT reached: the ticket's thresholds are stated next to the measured floor, the test pins
that the numbers do not fall further, and it does not count as meeting the criterion.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from tests.clinical_taxonomy_fixture import SEEDED_CLINICAL_TAXONOMY_JSON, seeded_taxonomy
from tests.eval.score_task1123 import (
    enrichment_timing_ms,
    load_gold,
    predict,
    report,
    wrong_label_codes,
)


@pytest.fixture(scope="module")
def scores() -> dict:
    return report(predict(load_gold(), seeded_taxonomy()))


def test_set_covers_every_department_and_at_least_300_mentions():
    gold = load_gold()
    assert len(gold) == 11
    assert sum(len(d["mentions"]) for d in gold.values()) >= 300


@pytest.mark.parametrize("split", ["all", "heldout"])
def test_ac5_absent_recall_and_precision(scores, split):
    absent = scores[split]["absent"]
    assert absent["recall"] >= 0.90
    assert absent["precision"] >= 0.85


def test_ac8_medication_precision_and_drug_recall(scores):
    medication = scores["all"]["medication"]
    assert medication["precisionAfter"] >= 0.90
    assert medication["retainedOfGoldDrug"] == 1.0


def test_ac8_lab_value_measured_floor_threshold_not_met(scores):
    lab = scores["all"]["labValue"]
    # Ticket: precision >= 0.85, recall >= 0.90. Measured: see the README; NOT met.
    assert lab["precisionAfterStrict"] >= 0.69
    assert lab["precisionAfterStrict"] > lab["precisionBefore"]
    assert lab["retainedOfGoldLab"] >= 0.88


def test_ac12_denied_or_stopped_drugs_measured_floor_threshold_not_met(scores):
    # Ticket: >= 0.90 not PRESENT. Measured: see the README; NOT met.
    assert scores["all"]["deniedOrStoppedDrugsNotPresent"]["rate"] >= 0.83


def test_ac11_no_code_on_a_span_with_the_wrong_label():
    assert wrong_label_codes(load_gold(), seeded_taxonomy()) == []


def test_ac10_enrichment_passes_stay_under_200_ms_at_p95_here():
    # This machine, enrichment only. The cluster re-measure is NOT RUN.
    assert enrichment_timing_ms(load_gold(), seeded_taxonomy())["p95Ms"] <= 200


def _strings(value: object) -> list[str]:
    if isinstance(value, str):
        return [value]
    if isinstance(value, dict):
        return [s for item in value.values() for s in _strings(item)]
    if isinstance(value, list):
        return [s for item in value for s in _strings(item)]
    return []


def test_the_scored_rules_are_the_rules_the_seed_writes():
    # The numbers above hold only for the row the seed ships; catch a one-sided edit.
    fixture = SEEDED_CLINICAL_TAXONOMY_JSON
    seed = Path(__file__).parents[4] / "packages/database/src/prisma/db_main/seed/ai-models/nlp.ts"
    source = seed.read_text()
    rules = [fixture["assertion"], fixture["labelValidators"]]
    missing = [s for s in _strings(rules) if f"'{s}'" not in source and f'"{s}"' not in source]
    assert missing == []
