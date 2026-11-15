#!/usr/bin/env bash
# Run one Python service's test suite (port of the GitLab `test-<svc>` jobs in
# .gitlab/ci/test.yml).
#
# Installs come from the workspace lockfile (`uv sync --frozen`), not a fresh
# resolve: the GitLab jobs' `pip install ".[test]"` floated to whatever PyPI
# served that day, which is how a new anthropic release (httpx → httpx2) broke
# the text suite without a single repo change. Workspace members install
# editable from this checkout, which is what hope_worktree_guard requires.
#
# Usage: .github/scripts/test-python.sh <stt|text|tts|guardrail|harness|nlp>
# Writes junit XML to $RUNNER_TEMP/junit/ (or ./junit/ locally).
set -euo pipefail

svc="${1:?service name required}"
root="$(git rev-parse --show-toplevel)"
junit="${RUNNER_TEMP:-$root}/junit"
mkdir -p "$junit"
cd "$root"

case "$svc" in
  harness) extras=(--extra test --extra eval --extra rag --extra guardrails) ;;
  stt|text|tts|guardrail|nlp) extras=(--extra test) ;;
  *) echo "unknown service: $svc" >&2; exit 2 ;;
esac

export UV_PROJECT_ENVIRONMENT="${UV_PROJECT_ENVIRONMENT:-$root/.venv-ci}"
uv sync --frozen --python 3.11 --package "$svc" "${extras[@]}"
py="$UV_PROJECT_ENVIRONMENT/bin/python"

cd "apps/$svc"
case "$svc" in
  stt)
    "$py" -m pytest tests/ -v --tb=short --junitxml="$junit/stt.xml" \
      --ignore=tests/e2e/ --ignore=tests/integration/ -x
    "$py" -m pytest tests/integration/test_seed_geometry_parity.py -v --tb=short \
      --junitxml="$junit/stt-geometry-parity.xml"
    ;;
  text)
    export SUMMARY_AGENT_DATABASE_URL="${DATABASE_URL:-}" SUMMARY_AGENT_REDIS_URL="${REDIS_URL:-}" \
      CELERY_BROKER_URL="${REDIS_URL:-}" CELERY_RESULT_BACKEND="${REDIS_URL:-}"
    PYTHONPATH=src "$py" -m pytest src/text/tests/ -v --tb=short --junitxml="$junit/text.xml" -x
    ;;
  tts)
    PYTHONPATH=src "$py" -m pytest src/tts/tests/ -v --tb=short --junitxml="$junit/tts.xml" -x
    ;;
  guardrail)
    # The suite never connects, but redis.asyncio.from_url rejects an empty URL.
    export GUARDRAIL_REDIS_URL="${REDIS_URL:-redis://localhost:6379/0}"
    PYTHONPATH=src "$py" -m pytest src/guardrail/tests/ -v --tb=short --junitxml="$junit/guardrail.xml" -x
    ;;
  harness)
    PYTHONPATH=src "$py" -m pytest src/harness/tests/ -v --tb=short --junitxml="$junit/harness.xml" -x
    ;;
  nlp)
    "$py" -m pytest tests/ -v --tb=short --junitxml="$junit/nlp.xml" -x
    ;;
esac
