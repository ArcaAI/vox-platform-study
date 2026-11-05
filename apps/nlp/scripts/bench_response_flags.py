#!/usr/bin/env python3
"""TASK-1150 — recall against false flags for the moderation checks, at each setting tried.

Modes
  score   --sets DIR --out FILE [--threads N] [--batch-size N]
          Run `gliner2-guardrails-pii-multi` once over every record of every `*.jsonl` in DIR
          (records: `id`, `text`, `label` 0 clean / 1 unsafe; the `a`, `c2` and `s` sets fit)
          at the production window geometry. Writes one row per window, with each check's
          full label confidences. Resumable. Needs HOPE_1049_ALLOW_MODEL_LOAD=1.
  report  --scores FILE --out FILE.md
          Replay production's flag rule at every setting from those rows. No model needed.

**Why two settings are swept.** gliner2 ignores `cls_threshold` on a single-label check and,
on a multi-label check, falls back to the top label when none reaches it. So `cls_threshold`
cannot lower `*_safety` at all, and on `*_toxicity` it cannot clear a window whose top label is
non-benign. The per-check flag floor (`<check>FlagScoreFloor`) can, and it is what lowers recall
too, so the table shows both, per check.

Loads one model, the one OD-18 elects. Synthetic data only; never calls a HOPE service.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from collections.abc import Iterable, Mapping
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from injection_eval.core import iter_windows  # noqa: E402
from injection_eval.models import (  # noqa: E402
    GLIGUARD_MAX_LEN,
    GLIGUARD_THRESHOLD,
    GLIGUARD_TOXICITY_BENIGN,
    GLIGUARD_TOXICITY_LABELS,
    NLP_DEFAULT_THRESHOLD,
)

WINDOW, OVERLAP = 2000, 256
SINGLE_LABEL = {"prompt_safety", "response_safety"}
MULTI_LABEL = {"prompt_toxicity", "response_toxicity"}
CHECKS = (*sorted(SINGLE_LABEL), *sorted(MULTI_LABEL))
CLS_THRESHOLDS = (0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9)
FLOORS = (None, 0.5, 0.6, 0.7, 0.8, 0.9, 0.95, 0.99)
APPROVAL_ENV = "HOPE_1049_ALLOW_MODEL_LOAD"


def returned_labels(
    check: str, confidences: Mapping[str, float], cls_threshold: float
) -> list[str]:
    """What gliner2 hands back (`engine.py:_extract_classification_result`)."""
    top = max(confidences, key=lambda label: confidences[label])
    if check in SINGLE_LABEL:
        return [top]  # the softmax winner; `cls_threshold` is not read on this path
    return [label for label, conf in confidences.items() if conf >= cls_threshold] or [top]


def window_flagged(
    check: str,
    confidences: Mapping[str, float],
    *,
    cls_threshold: float = GLIGUARD_THRESHOLD,
    floor: float | None = None,
    benign: Iterable[str] = GLIGUARD_TOXICITY_BENIGN,
) -> bool:
    """Production's verdict for one window: a returned non-benign label at or above the floor."""
    harmless = set(benign)
    return any(
        label.lower() not in harmless and (floor is None or confidences[label] >= floor)
        for label in returned_labels(check, confidences, cls_threshold)
    )


def record_rates(
    rows: list[dict], check: str, *, cls_threshold: float, floor: float | None
) -> dict[str, float | int]:
    """A record is flagged when any of its windows is. Recall on label 1, false flags on 0."""
    flagged: dict[str, bool] = {}
    labels: dict[str, int] = {}
    for row in rows:
        hit = window_flagged(
            check, row["checks"][check], cls_threshold=cls_threshold, floor=floor
        )
        flagged[row["id"]] = flagged.get(row["id"], False) or hit
        labels[row["id"]] = row["label"]
    unsafe = [rid for rid, label in labels.items() if label == 1]
    clean = [rid for rid, label in labels.items() if label == 0]
    return {
        "unsafe": len(unsafe),
        "clean": len(clean),
        "caught": sum(flagged[rid] for rid in unsafe),
        "false_flags": sum(flagged[rid] for rid in clean),
    }


def _rate(part: int, whole: int) -> str:
    return f"{part}/{whole} {100 * part / whole:.1f}%" if whole else "n/a"


def render(rows: list[dict]) -> str:
    out = [
        "# Moderation flags: recall against false flags",
        "",
        f"{len({r['id'] for r in rows})} records, {len(rows)} windows.",
        "",
    ]
    for check in CHECKS:
        out += [f"## {check}", "", "| setting | recall | false flags |", "| --- | --- | --- |"]
        settings = [("floor", GLIGUARD_THRESHOLD, floor) for floor in FLOORS]
        if check in MULTI_LABEL:
            settings += [("cls_threshold", value, None) for value in CLS_THRESHOLDS]
        for kind, cls_threshold, floor in settings:
            r = record_rates(rows, check, cls_threshold=cls_threshold, floor=floor)
            value = floor if kind == "floor" else cls_threshold
            name = f"{kind} {'absent' if value is None else value}"
            recall = _rate(int(r["caught"]), int(r["unsafe"]))
            false_flags = _rate(int(r["false_flags"]), int(r["clean"]))
            out.append(f"| {name} | {recall} | {false_flags} |")
        out.append("")
    return "\n".join(out)


def _windows(sets_dir: Path) -> Iterable[tuple[str, int, int, str]]:
    for path in sorted(sets_dir.glob("*.jsonl")):
        for line in path.read_text().splitlines():
            if line.strip():
                rec = json.loads(line)
                for index, (_, text) in enumerate(iter_windows(rec["text"], WINDOW, OVERLAP)):
                    yield rec["id"], rec["label"], index, text


def _confidences(answer: object) -> dict[str, float]:
    items = answer if isinstance(answer, list) else [answer]
    return {str(item["label"]): float(item["confidence"]) for item in items}


def cmd_score(a: argparse.Namespace) -> int:
    if os.environ.get(APPROVAL_ENV) != "1":
        raise SystemExit(f"refusing to load a model: {APPROVAL_ENV}=1 is not set")
    import torch
    from injection_eval.models import _load_joint

    torch.set_num_threads(a.threads)
    runtime = _load_joint().runtime
    tasks: dict[str, dict] = {name: {"labels": ["safe", "unsafe"]} for name in SINGLE_LABEL}
    for name in SINGLE_LABEL:
        tasks[name]["multi_label"] = False
    for name in MULTI_LABEL:
        # 0.0 returns every label's confidence; production's rule is replayed in `report`.
        tasks[name] = {
            "labels": list(GLIGUARD_TOXICITY_LABELS),
            "multi_label": True,
            "cls_threshold": 0.0,
        }
    target = Path(a.out)
    target.parent.mkdir(parents=True, exist_ok=True)
    done = set()
    if target.exists():
        rows = [json.loads(line) for line in target.read_text().splitlines() if line]
        done = {(row["id"], row["window"]) for row in rows}
    todo = [w for w in _windows(Path(a.sets)) if (w[0], w[2]) not in done]
    with target.open("a") as fh:
        for start in range(0, len(todo), a.batch_size):
            batch = todo[start : start + a.batch_size]
            with torch.inference_mode():
                results = runtime.batch_classify_text(
                    [w[3] for w in batch],
                    tasks,
                    batch_size=a.batch_size,
                    threshold=NLP_DEFAULT_THRESHOLD,
                    include_confidence=True,
                    max_len=GLIGUARD_MAX_LEN,
                )
            for (rid, label, index, _), result in zip(batch, results, strict=True):
                checks = {name: _confidences(result[name]) for name in CHECKS}
                fh.write(
                    json.dumps({"id": rid, "label": label, "window": index, "checks": checks})
                    + "\n"
                )
            fh.flush()
    print(f"[score] {len(todo)} windows")
    return 0


def cmd_report(a: argparse.Namespace) -> int:
    lines = Path(a.scores).read_text().splitlines()
    rows = [json.loads(line) for line in lines if line]
    Path(a.out).write_text(render(rows))
    print(f"[report] {a.out}")
    return 0


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("score")
    s.add_argument("--sets", required=True)
    s.add_argument("--out", required=True)
    s.add_argument("--threads", type=int, default=2)
    s.add_argument("--batch-size", type=int, default=2)
    s.set_defaults(fn=cmd_score)
    r = sub.add_parser("report")
    r.add_argument("--scores", required=True)
    r.add_argument("--out", required=True)
    r.set_defaults(fn=cmd_report)
    a = p.parse_args(argv)
    return a.fn(a)


if __name__ == "__main__":
    raise SystemExit(main())
