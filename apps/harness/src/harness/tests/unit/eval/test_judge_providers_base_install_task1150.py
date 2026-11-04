"""The harness image ships no `eval` extra, so no `httpx2` (TASK-1150, found on deploy).

`harness.temporal.activities` imports `harness.eval.judge.providers`, so a top-level `import httpx2`
there stops the worker at boot on a base install while every local test stays green: the dev env
has the extra.
"""

import subprocess
import sys

_BLOCK = """
import sys

class _Absent:
    def find_spec(self, name, path=None, target=None):
        if name == "httpx2" or name.startswith("httpx2."):
            raise ModuleNotFoundError(f"No module named {name!r}", name=name)

sys.meta_path.insert(0, _Absent())
import harness.eval.judge.providers
assert "httpx2" not in sys.modules
"""


def test_judge_providers_import_without_httpx2() -> None:
    result = subprocess.run(
        [sys.executable, "-c", _BLOCK], capture_output=True, text=True, timeout=120, check=False
    )
    assert result.returncode == 0, result.stderr[-800:]
