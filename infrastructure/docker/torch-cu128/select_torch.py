"""Keep only the torch/CUDA packages from a `uv export` requirements file (TASK-1190).

usage: python select_torch.py <exported.txt> <out.txt>

Keeps each requirement block (the `name==version ; marker` line plus its
`--hash` continuation lines) whose name is torch, triton or an nvidia-*-cu12
wheel: the large, exactly pinned part. torch's small pure-Python deps (sympy,
fsspec, filelock, ...) are NOT here: each service resolves its own versions of
them (stt's production image runs newer ones than uv.lock). NOT torchaudio/torchvision:
a consumer that doesn't need them must not see them, because transformers
imports torchvision whenever it is installed (TASK-944), and torchvision needs
pillow, which nlp does not install.
Fails if torch itself is missing, so a lock change can't silently ship an
empty base.
"""

from __future__ import annotations

import re
import sys

KEEP = re.compile(r"^(torch|triton|nvidia-[a-z0-9-]+-cu12)$")


def main(src: str, dst: str) -> None:
    blocks: list[list[str]] = []
    for line in open(src):
        if line.startswith((" ", "\t")):
            if blocks:
                blocks[-1].append(line)
        elif re.match(r"^[A-Za-z0-9]", line):
            blocks.append([line])
    kept = [b for b in blocks if KEEP.match(re.split(r"[=<>; \\]", b[0], maxsplit=1)[0].lower())]
    names = {re.split(r"[=<>; \\]", b[0], maxsplit=1)[0].lower() for b in kept}
    if "torch" not in names:
        sys.exit("select_torch: torch is not in the export")
    with open(dst, "w") as f:
        for b in kept:
            f.writelines(b)
    print(f"select_torch: kept {len(kept)} of {len(blocks)} requirements: {sorted(names)}")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
