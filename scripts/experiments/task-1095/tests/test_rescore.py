"""rescore.py re-scores a stored record with the current rubric and keeps the old score."""

from __future__ import annotations

import rescore


def test_rescore_record_replaces_score_and_keeps_old():
    envelopes = rescore.load_envelopes()
    rec = {"input": "r3-790096-revisit", "note": "## Plan of Care – Current\nNot discussed", "score": {"aggregate": 0.1}}
    out = rescore.rescore_record(rec, envelopes)
    assert out["score_v1"] == {"aggregate": 0.1}
    assert "reported" in out["score"] and "criteria" in out["score"]
