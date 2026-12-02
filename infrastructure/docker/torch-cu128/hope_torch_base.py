"""hope-torch-base: keep the torch/CUDA layer of hope-torch-cu128 shared (TASK-1190).

hope-torch-cu128 installs torch and its CUDA wheels into /app/.venv ONCE, in one
layer. A service image built FROM it must not ship a second copy, so its build
venv (which also holds those packages) is reduced to the service's OWN packages
before the production stage copies it on top of the base:

  record   write the base's package set            (run in hope-torch-cu128)
  check    fail if the service's install changed any base package version
  freeze   write the full package set of this venv
  strip    delete every base package's files, using each one's own RECORD
  verify   fail unless this venv's package set equals a frozen one

Uses only the standard library, so it runs on any venv interpreter.
"""

from __future__ import annotations

import csv
import sys
from importlib import metadata
from pathlib import Path

BASE_LIST = Path("/app/.venv/.hope-torch-base.txt")


def _site_packages() -> Path:
    paths = [Path(p) for p in sys.path if p.endswith("site-packages")]
    if not paths:
        sys.exit("hope-torch-base: no site-packages on sys.path")
    return paths[0]


def _installed() -> dict[str, str]:
    site = _site_packages()
    out: dict[str, str] = {}
    for dist in metadata.distributions(path=[str(site)]):
        name = dist.metadata["Name"]
        if name:
            out[name.lower().replace("_", "-")] = dist.version
    return out


def _lines(pkgs: dict[str, str]) -> str:
    return "".join(f"{n}=={v}\n" for n, v in sorted(pkgs.items()))


def _read(path: Path) -> dict[str, str]:
    pkgs: dict[str, str] = {}
    for line in path.read_text().splitlines():
        if line.strip():
            name, _, version = line.partition("==")
            pkgs[name] = version
    return pkgs


def record() -> None:
    BASE_LIST.write_text(_lines(_installed()))
    print(f"hope-torch-base: recorded {len(_installed())} base packages in {BASE_LIST}")


def check() -> None:
    base, now = _read(BASE_LIST), _installed()
    bad = {n: (v, now.get(n)) for n, v in base.items() if now.get(n) != v}
    if bad:
        for n, (want, got) in sorted(bad.items()):
            print(f"  {n}: base {want}, this build {got}", file=sys.stderr)
        sys.exit(
            "hope-torch-base: this build changed packages that hope-torch-cu128 provides. "
            "Rebuild hope-torch-cu128 from the same uv.lock, or the image would run the "
            "base's version, not the locked one."
        )
    print(f"hope-torch-base: all {len(base)} base packages unchanged")


def freeze(dest: str) -> None:
    Path(dest).write_text(_lines(_installed()))


def strip() -> None:
    site = _site_packages()
    base = _read(BASE_LIST)
    removed = 0
    for dist in metadata.distributions(path=[str(site)]):
        name = (dist.metadata["Name"] or "").lower().replace("_", "-")
        if name not in base:
            continue
        files = dist.files or []
        if not files:
            sys.exit(f"hope-torch-base: {name} has no RECORD; cannot strip it safely")
        for f in files:
            p = Path(dist.locate_file(f))
            if p.is_file() or p.is_symlink():
                p.unlink()
                removed += 1
            # Bytecode compiled at install time is not listed in RECORD.
            if p.suffix == ".py":
                for pyc in (p.parent / "__pycache__").glob(f"{p.stem}.*.pyc"):
                    pyc.unlink()
    for p in sorted(site.rglob("*"), reverse=True):
        if p.is_dir() and not p.is_symlink() and not any(p.iterdir()):
            p.rmdir()
    print(f"hope-torch-base: stripped {len(base)} base packages ({removed} files)")


def verify(expected: str) -> None:
    want, now = _read(Path(expected)), _installed()
    if want != now:
        missing = sorted(set(want) - set(now))
        extra = sorted(set(now) - set(want))
        changed = sorted(n for n in set(want) & set(now) if want[n] != now[n])
        sys.exit(
            f"hope-torch-base: final venv differs from the build venv: "
            f"missing={missing} extra={extra} changed={changed}"
        )
    print(f"hope-torch-base: final venv matches the build venv ({len(now)} packages)")


def main() -> None:
    cmd, *args = sys.argv[1:] or ["?"]
    if cmd == "record":
        record()
    elif cmd == "check":
        check()
    elif cmd == "freeze" and len(args) == 1:
        freeze(args[0])
    elif cmd == "strip":
        strip()
    elif cmd == "verify" and len(args) == 1:
        verify(args[0])
    else:
        sys.exit("usage: hope-torch-base record|check|strip|freeze <file>|verify <file>")


if __name__ == "__main__":
    main()
