"""TASK-1096 P3 — re-score stored TASK-1095 runs with the CURRENT rubric (no model calls).

    ~/miniconda3/envs/arcaenv/bin/python rescore.py <run-dir> <out-dir>

Reads every ``<input>/<model>/<variant>/r*.json`` under ``run-dir``, scores its stored ``note``
again, writes the updated records to the same relative path under ``out-dir`` (the old score is kept
as ``score_v1``), then writes ``summary.{json,md}`` there via ``report.py`` — comparable like-for-like
with a re-run scored by the same rubric.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

import report
import score as scorer

RIG = Path(__file__).resolve().parent


def rescore_record(record: dict[str, Any], envelopes: dict[str, tuple[dict, str]]) -> dict[str, Any]:
    envelope, encounter = envelopes[record["input"]]
    out = dict(record)
    out["score_v1"] = record.get("score")
    out["score"] = (
        scorer.score_envelope_note(envelope, record["note"], encounter=encounter)
        if record.get("note")
        else {"aggregate": 0.0, "criteria": {}, "error": "no note"}
    )
    return out


def load_envelopes() -> dict[str, tuple[dict, str]]:
    manifest = json.loads((RIG / "inputs" / "manifest.json").read_text(encoding="utf-8"))
    return {
        i["id"]: (
            json.loads((RIG / "inputs" / i["file"]).read_text(encoding="utf-8")),
            i["scriptEncounter"],
        )
        for i in manifest["inputs"]
    }


def main() -> int:
    src, dst = Path(sys.argv[1]), Path(sys.argv[2])
    envelopes = load_envelopes()
    n = 0
    for path in sorted(src.rglob("r*.json")):
        record = json.loads(path.read_text(encoding="utf-8"))
        if "variant" not in record:
            continue
        target = dst / path.relative_to(src)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(
            json.dumps(rescore_record(record, envelopes), indent=2, ensure_ascii=False),
            encoding="utf-8",
        )
        n += 1
    summary = report.summarise(dst)
    (dst / "summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    md = "\n\n".join(
        [
            f"# TASK-1095 re-scored with the TASK-1096 P3 rubric ({n} runs from {src})",
            report._table("Per arm (model x variant, all inputs)", summary["arms"], ["model", "variant"]),
            report._table(
                "Per cell (input x model x variant)", summary["cells"], ["input", "model", "variant"]
            ),
        ]
    )
    (dst / "summary.md").write_text(md + "\n", encoding="utf-8")
    print(md)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
