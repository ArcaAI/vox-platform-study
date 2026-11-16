#!/usr/bin/env python3
"""Decide which container images a CI run builds (TASK-1182).

Every image gets a content tag, `src-<hash>`: a hash of the files it is built
from (its `.github/services.json` entry, its Dockerfile and its `paths`, plus
hope-python-base's hash for Python images). The same sources always map to the
same tag, so an image is built once and then reused by every later commit,
release and deploy that has the same sources.

Modes (env MODE):
  pr      build the images whose sources changed since BASE (nothing is pushed)
  push    with a registry: build every image whose src tag is missing there
          without one: build the images whose sources changed since BASE
  tag     release tag TAG: the images it selects; with a registry, build only
          the missing ones (the rest are promoted as they are)
  manual  SELECT = auto (as push), all, or a comma-separated list (forced)

Env     MODE, BASE (diff base commit; empty = treat everything as changed),
        TAG, SELECT, IMAGE_PREFIX (registry/namespace; empty = no registry),
        GITHUB_OUTPUT, GITHUB_STEP_SUMMARY
Writes  build (JSON list of service objects to build, base excluded),
        base (JSON: {hash, build, needed}), images (JSON {name: hash} for every
        image, base included), selected (JSON list of names a release tags),
        count.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache

MANIFEST = ".github/services.json"
BASE_IMAGE = "hope-python-base"


def git(*args: str, check: bool = True) -> str:
    result = subprocess.run(["git", *args], capture_output=True, text=True, check=False)
    if check and result.returncode != 0:
        sys.exit(f"git {' '.join(args)} failed: {result.stderr.strip()}")
    return result.stdout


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


def patterns(service: dict) -> list[re.Pattern[str]]:
    return [glob_to_regex(g) for g in [*service.get("paths", []), service["dockerfile"]]]


def matches(service: dict, path: str) -> bool:
    return any(p.match(path) for p in patterns(service))


def tracked_files() -> list[tuple[str, str]]:
    """(path, blob sha) for every file in HEAD."""
    files = []
    for line in git("ls-tree", "-r", "HEAD").splitlines():
        meta, path = line.split("\t", 1)
        files.append((path, meta.split()[2]))
    return files


def entry_text(service: dict) -> str:
    return json.dumps(service, sort_keys=True, separators=(",", ":"))


def compute_hashes(services: list[dict], files: list[tuple[str, str]]) -> dict[str, str]:
    hashes: dict[str, str] = {}
    ordered = sorted(services, key=lambda s: s["name"] != BASE_IMAGE)  # base first
    for service in ordered:
        digest = hashlib.sha256(entry_text(service).encode())
        for path, blob in files:
            if matches(service, path):
                digest.update(f"{path}\0{blob}\n".encode())
        if service.get("pythonBase"):
            digest.update(f"base\0{hashes[BASE_IMAGE]}\n".encode())
        hashes[service["name"]] = digest.hexdigest()[:16]
    return hashes


def changed_since(base: str, services: list[dict]) -> set[str] | None:
    """Names whose sources changed since `base`; None = treat all as changed."""
    if not base:
        return None
    diff = subprocess.run(["git", "diff", "--name-only", "--no-renames", base, "HEAD"],
                          capture_output=True, text=True, check=False)
    if diff.returncode != 0:
        print(f"::warning::git diff against {base[:9]} failed; treating every image as changed")
        return None
    paths = [p for p in diff.stdout.splitlines() if p]
    old = subprocess.run(["git", "show", f"{base}:{MANIFEST}"], capture_output=True, text=True, check=False)
    old_entries = {}
    if old.returncode == 0:
        old_entries = {s["name"]: entry_text(s) for s in json.loads(old.stdout).get("services", [])}
    changed = {s["name"] for s in services
               if old_entries.get(s["name"]) != entry_text(s) or any(matches(s, p) for p in paths)}
    if BASE_IMAGE in changed:
        changed |= {s["name"] for s in services if s.get("pythonBase")}
    return changed


def exists(ref: str) -> bool:
    return subprocess.run(["docker", "buildx", "imagetools", "inspect", ref],
                          capture_output=True, text=True, check=False).returncode == 0


def select_for_tag(tag: str, services: list[dict]) -> list[dict]:
    prefix = tag.split("-", 1)[0]
    if prefix == "ALL":
        return list(services)
    return [s for s in services if prefix in s.get("tagPrefixes", [])]


def plan(env: dict[str, str], services: list[dict], hashes: dict[str, str],
         changed: set[str] | None, have=exists) -> dict:
    mode, prefix = env.get("MODE", "push"), env.get("IMAGE_PREFIX", "")
    by_name = {s["name"]: s for s in services}
    names = [s["name"] for s in services]

    def missing(candidates: list[str]) -> list[str]:
        refs = {n: f"{prefix}/{n}:src-{hashes[n]}" for n in candidates}
        with ThreadPoolExecutor(max_workers=8) as pool:
            found = dict(zip(refs, pool.map(have, refs.values())))
        return [n for n in candidates if not found[n]]

    def changed_names() -> list[str]:
        return names if changed is None else [n for n in names if n in changed]

    selected: list[str] = []
    if mode == "pr":
        candidates, force = changed_names(), True
    elif mode == "tag":
        selected = [s["name"] for s in select_for_tag(env["TAG"], services)]
        candidates, force = selected, not prefix
    elif mode == "manual" and env.get("SELECT", "auto") not in ("", "auto"):
        want = names if env["SELECT"] == "all" else [w.strip() for w in env["SELECT"].split(",") if w.strip()]
        unknown = [w for w in want if w not in by_name]
        if unknown:
            sys.exit(f"::error::unknown image(s): {', '.join(unknown)}")
        candidates, force = want, True
    else:  # push, manual auto
        candidates, force = (names, False) if prefix else (changed_names(), True)

    build = candidates if (force or not prefix) else missing(candidates)
    # The base is a build input, not a deliverable on its own.
    needed = any(by_name[n].get("pythonBase") for n in build) or BASE_IMAGE in build
    if prefix:
        base_build = needed and (BASE_IMAGE in build or bool(missing([BASE_IMAGE])))
    else:
        base_build = False  # each Python image builds the base locally in its own job
    return {
        "build": [by_name[n] for n in build if n != BASE_IMAGE],
        "base": {"hash": hashes[BASE_IMAGE], "build": base_build, "needed": needed},
        "images": hashes,
        "selected": selected,
    }


def main() -> None:
    env = dict(os.environ)
    services = json.load(open(MANIFEST, encoding="utf-8"))["services"]
    hashes = compute_hashes(services, tracked_files())
    result = plan(env, services, hashes, changed_since(env.get("BASE", ""), services))
    names = [s["name"] for s in result["build"]]
    with open(env["GITHUB_OUTPUT"], "a", encoding="utf-8") as out:
        out.write(f"build={json.dumps(result['build'], separators=(',', ':'))}\n")
        out.write(f"base={json.dumps(result['base'], separators=(',', ':'))}\n")
        out.write(f"images={json.dumps(result['images'], separators=(',', ':'))}\n")
        out.write(f"selected={json.dumps(result['selected'])}\n")
        out.write(f"count={len(names)}\n")
    summary = [
        "### Image plan",
        f"- mode: `{env.get('MODE')}` · registry: `{env.get('IMAGE_PREFIX') or 'none (build and scan only)'}`",
        f"- build: {', '.join(f'`{n}`' for n in names) or 'nothing (no image sources changed)'}",
        f"- python base: {'build' if result['base']['build'] else 'reuse' if result['base']['needed'] else 'not needed'}"
        f" (`src-{result['base']['hash']}`)",
    ]
    if result["selected"]:
        summary.append(f"- release selects: {', '.join(f'`{n}`' for n in result['selected'])}")
    with open(env.get("GITHUB_STEP_SUMMARY", os.devnull), "a", encoding="utf-8") as fh:
        fh.write("\n".join(summary) + "\n")
    print("\n".join(summary))


if __name__ == "__main__":
    main()
