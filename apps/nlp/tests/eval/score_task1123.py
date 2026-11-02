"""Scorer for the TASK-1123 labelled set: replays the row's rules on the recorded model spans."""

from __future__ import annotations

import json
import statistics
import time
import uuid
from pathlib import Path
from typing import Any

from nlp.schemas.classification import TokenClassificationResponse
from nlp.schemas.clinical_taxonomy import ClinicalTaxonomy
from nlp.schemas.common import Entity, TextPosition
from nlp.services.assertion import NegExAssertionClassifier
from nlp.services.label_validator import apply_label_validators
from nlp.services.ontology_linker import OntologyLinker
from nlp.services.vitals_extractor import extract_vitals

GOLD = Path(__file__).parent / "fixtures" / "ner_gold_task1123.json"
ASSERTION_LABELS = ("MEDICATION", "SIGN_SYMPTOM", "DISEASE_DISORDER")


def load_gold() -> dict[str, Any]:
    return json.loads(GOLD.read_text())["departments"]


def _entity(text: str, mention: dict[str, Any]) -> Entity:
    span = text[mention["start"] : mention["end"]]
    return Entity(
        id=str(uuid.uuid4()),
        text=span,
        normalized_text=span.strip().lower(),
        entity_type=mention["label"],
        confidence=0.5,
        position=TextPosition(start=mention["start"], end=mention["end"]),
    )


def predict(gold: dict[str, Any], taxonomy: ClinicalTaxonomy) -> list[dict[str, Any]]:
    """One row per mention: gold fields plus `pred`, `kept` (validator) and `split`."""
    classifier = NegExAssertionClassifier.from_taxonomy(taxonomy.assertion)
    rows: list[dict[str, Any]] = []
    for name, dept in gold.items():
        text = dept["text"]
        entities = [_entity(text, m) for m in dept["mentions"]]
        classifier.classify(text, entities)
        response = TokenClassificationResponse(
            entities=entities, model_version="eval", inference_ms=0, device="cpu"
        )
        kept = {id(e) for e in apply_label_validators(text, response, taxonomy).entities}
        for mention, entity in zip(dept["mentions"], entities, strict=True):
            rows.append(
                {
                    **mention,
                    "dept": name,
                    "split": dept["split"],
                    "text": entity.text,
                    "pred": entity.assertion.value,
                    "kept": id(entity) in kept,
                }
            )
    return rows


def _ratio(hit: int, total: int) -> float | None:
    return round(hit / total, 3) if total else None


def absent_scores(rows: list[dict[str, Any]]) -> dict[str, Any]:
    """ABSENT recall and precision over mentions; OTHER (not a claim) is out of scope."""
    rows = [r for r in rows if r["assertion"] != "OTHER"]
    tp = sum(r["assertion"] == "ABSENT" and r["pred"] == "ABSENT" for r in rows)
    gold = sum(r["assertion"] == "ABSENT" for r in rows)
    predicted = sum(r["pred"] == "ABSENT" for r in rows)
    return {
        "n": len(rows),
        "recall": _ratio(tp, gold),
        "precision": _ratio(tp, predicted),
        "goldAbsent": gold,
    }


def report(rows: list[dict[str, Any]]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for split in ("dev", "heldout", "all"):
        part = [r for r in rows if split == "all" or r["split"] == split]
        scope = [r for r in part if r["label"] in ASSERTION_LABELS]
        section: dict[str, Any] = {"absent": absent_scores(scope)}
        section["absentByLabel"] = {
            label: absent_scores([r for r in scope if r["label"] == label])
            for label in ASSERTION_LABELS
        }
        drugs = [r for r in part if r["label"] == "MEDICATION" and r["med"]]
        negated = [r for r in drugs if r["assertion"] in ("ABSENT", "HISTORICAL")]
        section["deniedOrStoppedDrugsNotPresent"] = {
            "n": len(negated),
            "rate": _ratio(sum(r["pred"] != "PRESENT" for r in negated), len(negated)),
        }
        labs = [r for r in part if r["label"] == "LAB_VALUE"]
        kept = [r for r in labs if r["kept"]]
        section["labValue"] = {
            "n": len(labs),
            "kept": len(kept),
            "precisionBefore": _ratio(sum(r["lab"] == "LAB" for r in labs), len(labs)),
            "precisionAfterStrict": _ratio(sum(r["lab"] == "LAB" for r in kept), len(kept)),
            "precisionAfterCountingVitals": _ratio(
                sum(r["lab"] in ("LAB", "VITAL") for r in kept), len(kept)
            ),
            "retainedOfGoldLab": _ratio(
                sum(r["lab"] == "LAB" for r in kept), sum(r["lab"] == "LAB" for r in labs)
            ),
        }
        meds = [r for r in part if r["label"] == "MEDICATION"]
        kept_meds = [r for r in meds if r["kept"]]
        section["medication"] = {
            "n": len(meds),
            "precisionBefore": _ratio(sum(bool(r["med"]) for r in meds), len(meds)),
            "precisionAfter": _ratio(sum(bool(r["med"]) for r in kept_meds), len(kept_meds)),
            "retainedOfGoldDrug": _ratio(
                sum(bool(r["med"]) for r in kept_meds), sum(bool(r["med"]) for r in meds)
            ),
        }
        out[split] = section
    return out


def wrong_label_codes(gold: dict[str, Any], taxonomy: ClinicalTaxonomy) -> list[dict[str, Any]]:
    """Codes the linker attaches to a span the readers say is not a drug or not a lab (AC-11)."""
    linker = OntologyLinker.from_taxonomy(taxonomy.linker)
    wrong: list[dict[str, Any]] = []
    for dept in gold.values():
        text = dept["text"]
        for mention in dept["mentions"]:
            bad = (mention["label"] == "MEDICATION" and not mention["med"]) or (
                mention["label"] == "LAB_VALUE" and mention["lab"] == "WRONG"
            )
            if not bad:
                continue
            entity = _entity(text, mention)
            codes = linker.link(entity.text)
            if codes.has_any:
                wrong.append({"id": mention["id"], "text": entity.text})
    return wrong


def enrichment_timing_ms(gold: dict[str, Any], taxonomy: ClinicalTaxonomy) -> dict[str, float]:
    """The three taxonomy passes per run, on this machine. First call builds the regexes."""
    started = time.perf_counter()
    linker = OntologyLinker.from_taxonomy(taxonomy.linker)
    classifier = NegExAssertionClassifier.from_taxonomy(taxonomy.assertion)
    build_ms = (time.perf_counter() - started) * 1000
    runs: list[float] = []
    for _ in range(5):
        for dept in gold.values():
            text = dept["text"]
            entities = [_entity(text, m) for m in dept["mentions"]]
            started = time.perf_counter()
            for entity in entities:
                linker.link(entity.text)
            classifier.classify(text, entities)
            extract_vitals(text, taxonomy.vitals)
            runs.append((time.perf_counter() - started) * 1000)
    return {
        "firstCallBuildMs": round(build_ms, 2),
        "p95Ms": round(statistics.quantiles(runs, n=20)[-1], 2),
        "medianMs": round(statistics.median(runs), 2),
    }
