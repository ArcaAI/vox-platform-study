"""TASK-1095 — aggregate a run directory: mean / stdev per (input, model, variant) and per
(model, variant) across inputs, for the aggregate score, every criterion, wall time and tokens.

    ~/miniconda3/envs/arcaenv/bin/python report.py out/matrix-1   # writes summary.{json,md}
"""

from __future__ import annotations

import json
import statistics
import sys
from collections import defaultdict
from pathlib import Path
from typing import Any

METRICS = (
    "aggregate",
    "denial_polarity",
    "med_status",
    "dose_binding",
    "dialogue_leak",
    "misfiling",
    "hallucination",
    "template_adherence",
    "coverage",
    "wall_s",
    "prompt_tok",
    "completion_tok",
    "calls",
    "prompt_label_leak",
    "attribution",
    "dangling_fragment",
)
REPORTED = ("prompt_label_leak", "attribution", "dangling_fragment")  # counts, not in aggregate


def _metrics(record: dict[str, Any]) -> dict[str, float]:
    score = record.get("score") or {}
    crit = score.get("criteria") or {}
    out = {"aggregate": float(score.get("aggregate", 0.0))}
    for name in METRICS[1:9]:
        out[name] = float(crit[name]["score"]) if name in crit else 0.0
    out["wall_s"] = record.get("wall_ms", 0) / 1000
    out["prompt_tok"] = float(record.get("tokens", {}).get("prompt", 0))
    out["completion_tok"] = float(record.get("tokens", {}).get("completion", 0))
    out["calls"] = float(len(record.get("calls", [])))
    for name in REPORTED:
        out[name] = float((score.get("reported") or {}).get(name, {}).get("count", 0))
    return out


def _stat(values: list[float]) -> dict[str, float]:
    return {
        "mean": round(statistics.fmean(values), 4),
        "stdev": round(statistics.stdev(values), 4) if len(values) > 1 else 0.0,
        "n": len(values),
    }


def summarise(run_dir: Path) -> dict[str, Any]:
    per_cell: dict[tuple[str, str, str], list[dict[str, float]]] = defaultdict(list)
    errors: list[dict[str, Any]] = []
    for path in sorted(run_dir.rglob("r*.json")):
        record = json.loads(path.read_text(encoding="utf-8"))
        if "variant" not in record:
            continue
        per_cell[(record["input"], record["model"], record["variant"])].append(_metrics(record))
        if record.get("error"):
            errors.append({"path": str(path.relative_to(run_dir)), "error": record["error"]})
    cells = {
        "|".join(k): {m: _stat([r[m] for r in rows]) for m in METRICS} for k, rows in per_cell.items()
    }
    by_arm: dict[tuple[str, str], list[dict[str, float]]] = defaultdict(list)
    for (_input, model, variant), rows in per_cell.items():
        by_arm[(model, variant)].extend(rows)
    arms = {"|".join(k): {m: _stat([r[m] for r in rows]) for m in METRICS} for k, rows in by_arm.items()}
    return {"cells": cells, "arms": arms, "errors": errors}


def _table(title: str, rows: dict[str, dict[str, dict[str, float]]], key_names: list[str]) -> str:
    cols = ["aggregate", "denial_polarity", "med_status", "dose_binding", "dialogue_leak",
            "misfiling", "hallucination", "template_adherence", "coverage", "wall_s",
            "completion_tok", *REPORTED]  # fmt: skip
    head = "| " + " | ".join([*key_names, *cols, "n"]) + " |"
    sep = "|" + "---|" * (len(key_names) + len(cols) + 1)
    lines = [f"### {title}", "", head, sep]
    for key, stats in sorted(rows.items()):
        cells = [f"{stats[c]['mean']:.3f} ± {stats[c]['stdev']:.3f}" for c in cols]
        lines.append("| " + " | ".join([*key.split("|"), *cells, str(stats["aggregate"]["n"])]) + " |")
    return "\n".join(lines)


def main() -> int:
    run_dir = Path(sys.argv[1])
    summary = summarise(run_dir)
    (run_dir / "summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    md = "\n\n".join(
        [
            f"# TASK-1095 run summary — {run_dir.name}",
            _table("Per arm (model × variant, all inputs)", summary["arms"], ["model", "variant"]),
            _table("Per cell (input × model × variant)", summary["cells"], ["input", "model", "variant"]),
            "### Errors\n\n" + ("\n".join(f"- {e['path']}: {e['error']}" for e in summary["errors"]) or "none"),
        ]
    )
    (run_dir / "summary.md").write_text(md + "\n", encoding="utf-8")
    print(md)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
