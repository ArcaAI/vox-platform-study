"""TASK-1095 runner — offline: variant pass-through, the no-JIT-load guard, one canned run."""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

import pytest

import run

RIG = Path(__file__).resolve().parent.parent


def test_ledger_flag_kwarg_when_executor_accepts_it():
    async def execute_plan(plan, *, system, user_prefix, generate, ledger_first=False):
        return None

    class Plan:
        model_fields: dict = {}

    assert run.ledger_flag_mechanism(execute_plan, Plan) == "kwarg"


def test_ledger_flag_plan_field_when_model_carries_it():
    async def execute_plan(plan, *, system, user_prefix, generate):
        return None

    class Plan:
        model_fields = {"ledger_first": object()}

    assert run.ledger_flag_mechanism(execute_plan, Plan) == "plan_field"


def test_ledger_flag_ignored_when_absent():
    async def execute_plan(plan, *, system, user_prefix, generate):
        return None

    class Plan:
        model_fields: dict = {}

    assert run.ledger_flag_mechanism(execute_plan, Plan) == "ignored"


def test_model_must_be_loaded_unless_jit_allowed():
    listing = {
        "models": [
            {"key": "gemma-4-e2b-it-qat", "loaded_instances": [{"id": "gemma-4-e2b-it-qat"}]},
            {"key": "gemma-4-e4b-it-qat", "loaded_instances": []},
        ]
    }
    run.assert_model_loaded(listing, "gemma-4-e2b-it-qat")
    with pytest.raises(run.ModelNotLoaded):
        run.assert_model_loaded(listing, "gemma-4-e4b-it-qat")
    with pytest.raises(run.ModelNotLoaded):
        run.assert_model_loaded(listing, "nope")


def test_one_canned_run_goes_through_the_real_executor(tmp_path):
    harness = run.bootstrap_tree(run.DEFAULT_TREE)
    entry = run.load_manifest()["r3-790096-revisit"]
    envelope = json.loads((RIG / "inputs" / entry["file"]).read_text())
    keys = [h["key"] for h in envelope["plan"]["headings"]]
    answer = {k: "Not discussed" for k in keys}
    answer["plan_of_care_current"] = "Amlodipine 5 mg once daily started [S5 E1]."
    canned = tmp_path / "canned.json"
    canned.write_text(json.dumps(answer))
    generate = run.canned_generate(canned)
    record = asyncio.run(
        run.run_one(harness, entry, envelope, generate=generate, variant="baseline")
    )
    assert record["error"] is None
    assert "## Plan of Care – Current" in record["note"]
    assert "Amlodipine 5 mg once daily" in record["note"]
    assert record["calls"] and record["calls"][0]["kind"] == "call"
    assert record["variant_applied"] == "baseline"
    raw = json.loads(record["calls"][0]["content"])  # the model's own text, pre post-pass
    assert raw["plan_of_care_current"] == "Amlodipine 5 mg once daily started [S5 E1]."
    assert record["coverage"]["status"] in {"complete", "gaps", "unchecked"}
    assert 0 <= record["score"]["aggregate"] <= 1


def test_enrich_negations_appends_ledger_rows_to_the_today_block():
    entry = run.load_manifest()["r3-790096-new-visit"]
    envelope = json.loads((RIG / "inputs" / entry["file"]).read_text())
    facts, source = run.negation_facts(entry, prefer="oracle")
    assert source == "oracle" and any(f["statement"] == "No palpitations." for f in facts)
    enriched = run.enrich_negations(envelope, facts)
    today = next(b for b in enriched["plan"]["blocks"] if b["role"] == "encounter_ledger")
    assert "E1-F94 negation: No palpitations. [S5]" in today["content"]
    original = next(b for b in envelope["plan"]["blocks"] if b["role"] == "encounter_ledger")
    assert "negation:" not in original["content"]  # the captured input is never mutated


def test_variant_plus_negations_reaches_the_ledger_first_executor(tmp_path):
    harness = run.bootstrap_tree(run.DEFAULT_TREE)
    entry = run.load_manifest()["r3-790096-new-visit"]
    envelope = json.loads((RIG / "inputs" / entry["file"]).read_text())
    keys = [h["key"] for h in envelope["plan"]["headings"]]
    answer = {k: "Not discussed" for k in keys}
    answer["presenting_complaints"] = "Chest tightness on climbing stairs [S3 E1]. Palpitations were noted [S5 E1]."
    canned = tmp_path / "canned.json"
    canned.write_text(json.dumps(answer))
    record = asyncio.run(
        run.run_one(
            harness,
            entry,
            envelope,
            generate=run.canned_generate(canned),
            variant="ledger_first_plus_negations",
            negations="oracle",
        )
    )
    assert record["variant_applied"] == "kwarg"
    assert record["negations_source"] == "oracle"
    assert record["ledger_first"]["denialsAvailable"] is True
    assert "Palpitations were noted" not in record["note"]
