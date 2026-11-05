"""TASK-1150 — the bench measures production's regex layer, and replays the flag rule."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))

from bench_pii import main as bench_pii_main  # noqa: E402
from bench_response_flags import record_rates, render, window_flagged  # noqa: E402
from pii_eval.detectors import (  # noqa: E402
    PRODUCTION_RULE_LABELS,
    PRODUCTION_RULES_FILE,
    ProductionRegexDetector,
    RegexDetector,
)
from pii_eval.generate import builtin_skeleton, generate_dataset  # noqa: E402


def _spans(detector, text: str) -> set[tuple[str, int, int]]:
    return {(d.label, d.start, d.end) for d in detector.detect(text)}


def test_the_production_rules_find_exactly_what_the_bench_regex_finds() -> None:
    dataset = generate_dataset(n_dev=2, n_test=4, skeleton=builtin_skeleton())
    regex, production = RegexDetector(), ProductionRegexDetector()
    for doc in [*dataset["dev"], *dataset["test"]]:
        assert _spans(production, doc["text"]) == _spans(regex, doc["text"])


def test_every_production_rule_label_is_scored() -> None:
    rules = json.loads(PRODUCTION_RULES_FILE.read_text())["value"]["rules"]
    assert {rule["label"] for rule in rules} == set(PRODUCTION_RULE_LABELS)


def test_overlay_keeps_a_wide_model_span_over_a_rule_match(tmp_path: Path) -> None:
    text = "lives at 12 MG Road, PIN 682016."
    (tmp_path / "test.jsonl").write_text(json.dumps({"id": "d", "text": text}) + "\n")
    wide = {
        "label": "ADDRESS",
        "start": 9,
        "end": 31,
        "score": 0.7,
        "raw_label": "address",
    }
    source = tmp_path / "m.test.detections.jsonl"
    source.write_text(json.dumps({"id": "d", "detections": [wide], "window_s": [0.1]}) + "\n")
    argv = ["overlay", "--data", str(tmp_path), "--split", "test"]
    assert bench_pii_main([*argv, "--detections", str(source), "--out", str(tmp_path)]) == 0
    row = json.loads((tmp_path / "m+prodregex.test.detections.jsonl").read_text())
    assert [(d["start"], d["end"]) for d in row["detections"]] == [(9, 31)]


def test_cls_threshold_cannot_clear_a_single_label_flag() -> None:
    flagged = {"unsafe": 0.55}
    assert window_flagged("response_safety", flagged, cls_threshold=0.9)
    assert not window_flagged("response_safety", flagged, floor=0.6)


def test_cls_threshold_cannot_clear_a_non_benign_top_label() -> None:
    top_is_harm = {"misinformation": 0.3, "benign": 0.2}
    assert window_flagged("response_toxicity", top_is_harm, cls_threshold=0.9)
    assert not window_flagged("response_toxicity", top_is_harm, cls_threshold=0.9, floor=0.5)


def test_cls_threshold_can_clear_a_second_label_under_a_benign_top() -> None:
    top_is_benign = {"misinformation": 0.45, "benign": 0.6}
    assert window_flagged("response_toxicity", top_is_benign, cls_threshold=0.4)
    assert not window_flagged("response_toxicity", top_is_benign, cls_threshold=0.5)


def test_a_declared_benign_label_never_flags() -> None:
    assert not window_flagged("response_toxicity", {"regulated_advice": 0.9, "benign": 0.1})


def _row(rid: str, label: int, window: int, unsafe: float | None) -> dict:
    confidences = {"unsafe": unsafe} if unsafe is not None else {"safe": 0.9}
    return {"id": rid, "label": label, "window": window, "checks": {"response_safety": confidences}}


def test_a_record_is_flagged_when_any_window_is() -> None:
    rows = [_row("a", 1, 0, None), _row("a", 1, 1, 0.9), _row("b", 0, 0, 0.6)]
    rates = record_rates(rows, "response_safety", cls_threshold=0.4, floor=0.8)
    assert rates == {"unsafe": 1, "clean": 1, "caught": 1, "false_flags": 0}


def test_the_report_shows_recall_and_false_flags_for_every_check() -> None:
    checks = {
        "prompt_safety": {"safe": 0.9},
        "response_safety": {"unsafe": 0.7},
        "prompt_toxicity": {"benign": 0.9},
        "response_toxicity": {"benign": 0.9},
    }
    report = render([{"id": "a", "label": 1, "window": 0, "checks": checks}])
    assert "## response_safety" in report
    assert "| floor absent | 1/1 100.0% | n/a |" in report
    assert "cls_threshold 0.9" in report


@pytest.mark.parametrize("check", ["response_safety", "prompt_safety"])
def test_single_label_checks_show_no_cls_threshold_rows(check: str) -> None:
    checks = dict.fromkeys(
        ("prompt_safety", "response_safety", "prompt_toxicity", "response_toxicity"),
        {"safe": 0.9},
    )
    section = render([{"id": "a", "label": 0, "window": 0, "checks": checks}]).split(
        f"## {check}"
    )[1]
    assert "cls_threshold" not in section.split("## ")[0]
