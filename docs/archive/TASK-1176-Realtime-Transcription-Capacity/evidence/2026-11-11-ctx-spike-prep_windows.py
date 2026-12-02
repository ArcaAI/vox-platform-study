"""TASK-1176 D-14 spike: cut the TASK-1118 SYNTHETIC audio into scored windows (CPU, no GPU).

Source: `docs/implementation/TASK-1118-ArcaAI-UAT-Tenant-E2E/testdata/audio/*.wav`, voiced by
`scripts/09-make-audio.py` from the synthetic transcripts in `testdata/<DEPT>.json` (`"synthetic": true`):
one `say` render per transcript turn, joined by exactly 350 ms of digital silence (int16 zeros).

Alignment: every run of >= 5600 consecutive zero samples (350 ms) is a turn boundary. A file is used
only when its number of segments equals the number of `Doctor:/Patient:/Attendant:` turns of its
transcript; segment k then carries turn k's text as its reference, exactly.

Selection (fixed seed):
  pieces   contiguous runs of whole turns (inner 350 ms gaps kept): N of 12-14 s and N of 24-28 s,
           non-overlapping across both lengths (standard W-10)
  accuracy every single turn of 1.0 to 7.0 s inside the selected pieces (each turn once)
  stream   the throughput loop cuts its random windows from the concatenated pieces

Transport: the link to the GPU host carries about 17 KB/s, so the pieces travel as 8-bit mu-law
(G.711 curve, about 38 dB SNR) packed with xz: `payload.xz` + `windows.json` (offsets, references).
Every engine decodes the same decoded samples, so comparisons between engines are unaffected.
Scratch only; never committed.
"""

from __future__ import annotations

import argparse
import json
import lzma
import os
import random
import re
import wave

import numpy as np

SR = 16000
GAP = 5600


def turns(transcript: str) -> list[str]:
    out = []
    for line in transcript.splitlines():
        m = re.match(r"^\s*(Doctor|Patient|Attendant)\s*:\s*(.+)$", line)
        if m:
            out.append(m.group(2).strip())
    return out


def segments(a: np.ndarray) -> list[tuple[int, int]]:
    z = (a == 0).astype(np.int8)
    edges = np.diff(np.concatenate([[0], z, [0]]))
    starts, ends = np.where(edges == 1)[0], np.where(edges == -1)[0]
    segs, prev = [], 0
    for s, e in zip(starts, ends):
        if e - s >= GAP:
            if s > prev:
                segs.append((prev, s))
            prev = e
    if prev < len(a):
        segs.append((prev, len(a)))
    return segs


def mulaw_encode(x: np.ndarray) -> np.ndarray:
    y = x.astype(np.float64) / 32768.0
    y = np.sign(y) * np.log1p(255 * np.abs(y)) / np.log1p(255)
    return np.clip(np.round((y + 1) / 2 * 255), 0, 255).astype(np.uint8)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", required=True, help="TASK-1118 ticket folder")
    ap.add_argument("--out", required=True)
    ap.add_argument("--n-pieces", type=int, default=28, help="per length")
    ap.add_argument("--max-accuracy", type=int, default=300)
    a = ap.parse_args()

    man = json.load(open(os.path.join(a.root, "testdata", "audio", "manifest.json")))
    files = []
    report = {"files": 0, "files_aligned": 0, "turns": 0}
    for m in man:
        d = json.load(open(os.path.join(a.root, "testdata", m["dept"] + ".json")))
        assert d.get("synthetic") is True
        encs = {e["id"]: e for e in d["encounters_new_visit"] + d["encounters_revisit"]}
        texts = turns(encs[m["encounterId"]]["transcript"])
        with wave.open(os.path.join(a.root, m["file"])) as w:
            assert w.getframerate() == SR and w.getnchannels() == 1 and w.getsampwidth() == 2
            pcm = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16)
        report["files"] += 1
        segs = segments(pcm)
        if len(segs) != len(texts):
            continue
        report["files_aligned"] += 1
        report["turns"] += len(texts)
        files.append((os.path.splitext(os.path.basename(m["file"]))[0], pcm, segs, texts))

    # candidate pieces: (file index, first turn, last turn + 1)
    cands: dict[int, list[tuple[int, int, int]]] = {14: [], 28: []}
    for lo, hi in ((12.0, 14.0), (24.0, 28.0)):
        for fi, (_, _, segs, _) in enumerate(files):
            for i in range(len(segs)):
                j = i
                while j < len(segs) and (segs[j][1] - segs[i][0]) / SR <= hi:
                    j += 1
                if j > i and (segs[j - 1][1] - segs[i][0]) / SR >= lo:
                    cands[int(hi)].append((fi, i, j))
    rng = random.Random(1176)
    used: dict[int, set[int]] = {}
    chosen: list[tuple[int, int, int, int]] = []
    for hi in (28, 14):  # longest first, then fill with non-overlapping shorter pieces
        pool = cands[hi][:]
        rng.shuffle(pool)
        n = 0
        for fi, i, j in pool:
            if n >= a.n_pieces:
                break
            taken = used.setdefault(fi, set())
            if taken & set(range(i, j)):
                continue
            taken.update(range(i, j))
            chosen.append((hi, fi, i, j))
            n += 1

    blob, offset = [], 0
    meta = {"source": "TASK-1118 synthetic encounters (testdata/*.json synthetic=true)",
            "alignment": report, "encoding": "mu-law 8 bit, xz", "pieces": [], "accuracy": [], "w10": []}
    singles = []
    for hi, fi, i, j in sorted(chosen):
        stem, pcm, segs, texts = files[fi]
        s0, e0 = segs[i][0], segs[j - 1][1]
        pid = f"{stem}-p{hi}-{i:03d}"
        blob.append(pcm[s0:e0])
        meta["pieces"].append({"id": pid, "offset": int(offset), "length": int(e0 - s0)})
        for lang in ("ml", "en"):
            meta["w10"].append({"id": f"{pid}-{lang}", "audio": pid, "set": "syn", "lang": lang, "nominal_s": hi,
                                "seconds": round((e0 - s0) / SR, 2), "ref": " ".join(texts[i:j])})
        for k in range(i, j):
            dur = (segs[k][1] - segs[k][0]) / SR
            if 1.0 <= dur <= 7.0:
                singles.append({"id": f"{stem}-t{k:03d}", "audio": pid, "start": int(segs[k][0] - s0),
                                "end": int(segs[k][1] - s0), "seconds": round(dur, 2), "ref": texts[k]})
        offset += int(e0 - s0)
    acc = sorted(rng.sample(singles, min(a.max_accuracy, len(singles))), key=lambda x: x["id"])
    meta["accuracy"] = acc

    os.makedirs(a.out, exist_ok=True)
    payload = lzma.compress(mulaw_encode(np.concatenate(blob)).tobytes(), preset=9)
    open(os.path.join(a.out, "payload.xz"), "wb").write(payload)
    json.dump(meta, open(os.path.join(a.out, "windows.json"), "w"))
    print(json.dumps({**report, "pieces": {h: sum(1 for c in chosen if c[0] == h) for h in (14, 28)},
                      "audio_s": round(offset / SR, 1), "accuracy_windows": len(acc),
                      "accuracy_seconds_mean": round(float(np.mean([x["seconds"] for x in acc])), 2),
                      "payload_mb": round(len(payload) / 1e6, 2)}))


if __name__ == "__main__":
    main()
