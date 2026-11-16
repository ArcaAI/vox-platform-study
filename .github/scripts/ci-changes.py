#!/usr/bin/env python3
"""Decide which CI scopes need to run.

The diff base is the commit of the last SUCCESSFUL CI run on the same branch
(when it is an ancestor of HEAD), so a job runs only if something it covers
changed since the last time every job passed. Without such a run it falls
back to the PR merge-base or the push's previous commit. Merge-queue,
scheduled, manual and release-tag runs test everything.

Reads   .github/ci-filters.json
Env     EVENT, REF_TYPE, REPO, BRANCH, SHA, BEFORE, BASE_REF, WORKFLOW, GH_TOKEN,
        GITHUB_OUTPUT, GITHUB_STEP_SUMMARY, GITHUB_API_URL
Writes  one `<scope>=true|false` output per filter, plus all, base, reason and
        py_services (a JSON list for the Python test matrix).
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import urllib.parse
import urllib.request
from functools import lru_cache

PY_SERVICES = ["stt", "text", "tts", "guardrail", "harness", "nlp"]
ZERO_SHA = "0" * 40
# Runs from these events are not evidence that the tests passed:
# workflow_dispatch may have used skip_tests.
NOT_EVIDENCE = {"workflow_dispatch"}


def git(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(["git", *args], capture_output=True, text=True, check=False)


def is_ancestor(commit: str, head: str = "HEAD") -> bool:
    return git("merge-base", "--is-ancestor", commit, head).returncode == 0


def last_green_sha(env: dict[str, str]) -> str | None:
    """Head SHA of the newest successful CI run on this branch that HEAD contains."""
    url = (
        f"{env.get('GITHUB_API_URL', 'https://api.github.com')}/repos/{env['REPO']}"
        f"/actions/workflows/{env['WORKFLOW']}/runs?branch={urllib.parse.quote(env['BRANCH'], safe='')}&status=success&per_page=50"
    )
    request = urllib.request.Request(
        url,
        headers={
            "Authorization": f"Bearer {env['GH_TOKEN']}",
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            runs = json.load(response).get("workflow_runs", [])
    except Exception as error:  # an API hiccup must never skip tests
        print(f"::warning::could not list previous runs ({error}); falling back")
        return None
    for run in runs:  # newest first
        sha = run.get("head_sha", "")
        if run.get("event") in NOT_EVIDENCE or not sha:
            continue
        if git("cat-file", "-e", f"{sha}^{{commit}}").returncode == 0 and is_ancestor(sha):
            return sha
    return None


@lru_cache(maxsize=None)
def glob_to_regex(glob: str) -> re.Pattern[str]:
    out, i = [], 0
    while i < len(glob):
        if glob.startswith("**/", i):
            out.append("(?:.*/)?")
            i += 3
        elif glob.startswith("**", i):
            out.append(".*")
            i += 2
        elif glob[i] == "*":
            out.append("[^/]*")
            i += 1
        elif glob[i] == "?":
            out.append("[^/]")
            i += 1
        else:
            out.append(re.escape(glob[i]))
            i += 1
    return re.compile("^" + "".join(out) + "$")


def expand(filters: dict[str, list[str]], name: str, seen: frozenset[str] = frozenset()) -> list[str]:
    if name in seen:
        sys.exit(f"ci-filters.json: include cycle through {name}")
    globs: list[str] = []
    for entry in filters[name]:
        globs += expand(filters, entry[1:], seen | {name}) if entry.startswith("@") else [entry]
    return globs


def main() -> None:
    env = dict(os.environ)
    filters = json.load(open(".github/ci-filters.json", encoding="utf-8"))["filters"]
    event = env["EVENT"]

    base, reason = None, ""
    run_all = event in {"merge_group", "schedule", "workflow_dispatch"}
    if run_all:
        reason = f"{event}: everything runs"
    elif env.get("REF_TYPE") == "tag":
        # A release ships what the full suite passed on, not a diff of it.
        run_all, reason = True, "release tag: everything runs"
    else:
        base = last_green_sha(env)
        if base:
            reason = f"last successful CI run on {env['BRANCH']} ({base[:9]})"
        elif event == "pull_request" and env.get("BASE_REF"):
            merge_base = git("merge-base", f"origin/{env['BASE_REF']}", "HEAD").stdout.strip()
            base, reason = merge_base or None, f"no green run yet; merge-base with {env['BASE_REF']}"
        elif env.get("BEFORE") and env["BEFORE"] != ZERO_SHA and is_ancestor(env["BEFORE"]):
            base, reason = env["BEFORE"], "no green run yet; previous push"
        if not base:
            run_all, reason = True, "no usable diff base: everything runs"

    changed: list[str] = []
    if not run_all:
        diff = git("diff", "--name-only", "--no-renames", base, "HEAD")
        if diff.returncode != 0:
            run_all, reason = True, f"git diff failed ({diff.stderr.strip()}): everything runs"
        else:
            changed = [line for line in diff.stdout.splitlines() if line]

    results = {}
    for name in filters:
        patterns = [glob_to_regex(g) for g in expand(filters, name)]
        results[name] = run_all or any(p.match(path) for path in changed for p in patterns)
    py_services = [s for s in PY_SERVICES if results[s]]

    with open(env["GITHUB_OUTPUT"], "a", encoding="utf-8") as out:
        out.write(f"all={'true' if run_all else 'false'}\n")
        out.write(f"base={base or ''}\n")
        for name, hit in results.items():
            out.write(f"{name}={'true' if hit else 'false'}\n")
        out.write(f"py_services={json.dumps(py_services)}\n")

    summary = [
        "### Change detection",
        f"- diff base: {reason}",
        f"- changed files: {'all' if run_all else len(changed)}",
        f"- scopes: {', '.join(n for n, hit in results.items() if hit) or 'none: test jobs skip'}",
    ]
    with open(env.get("GITHUB_STEP_SUMMARY", os.devnull), "a", encoding="utf-8") as fh:
        fh.write("\n".join(summary) + "\n")
    print("\n".join(summary))


if __name__ == "__main__":
    main()
