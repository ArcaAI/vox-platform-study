"""TASK-1180 PY-12 — the worker image's dramatiq CLI must not install its own logging.

Without ``--skip-logging`` the dramatiq CLI calls ``logging.basicConfig`` with a
plain-text format in the parent and pipes each child's records through it, so
worker lines reached Loki as unparsed text beside the hope_obs JSON.
"""

import re
from pathlib import Path

DOCKERFILE = Path(__file__).resolve().parents[2] / "docker" / "Dockerfile"


def test_worker_cmd_runs_dramatiq_with_skip_logging() -> None:
    text = DOCKERFILE.read_text(encoding="utf-8")
    worker_stage = text[text.index("AS worker") :]
    (cmd,) = [line for line in worker_stage.splitlines() if line.startswith("CMD [")][-1:]
    assert re.search(r"-m dramatiq stt\.worker\b", cmd)
    assert "--skip-logging" in cmd
