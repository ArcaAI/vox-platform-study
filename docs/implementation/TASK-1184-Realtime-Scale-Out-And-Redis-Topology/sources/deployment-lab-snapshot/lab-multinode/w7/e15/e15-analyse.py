#!/usr/bin/env python3
"""TASK-1184 E-15 C3/C4 analyser (run locally on the pulled bundle).
usage: e15-analyse.py <case-dir> <chain-log> <case-id>
case-dir holds watch.log, follow.log, logs/<uid>.log (kubectl logs --timestamps), w.log (the volume file), read.txt.
Integrity: every acked seq must be in the file, once. An ack whose seq is above the file's last seq counts as LOST unless its pod
epoch is after the file read (the writer keeps running while the file is read).
Timeline: from the chain's 'qm stop'/'qm start' epochs and the ~1 s watcher samples (first sample showing each state)."""
import glob, os, re, sys

d, chain, cid = sys.argv[1:4]
acks, starts, ioerr = [], [], []
for f in sorted(glob.glob(f"{d}/logs/*.log")):
    uid = os.path.basename(f)[:-4]
    for line in open(f, errors="replace"):
        p = line.split()
        if len(p) >= 4 and p[1] == "ack":
            acks.append((int(p[2]), float(p[3]), uid))
        elif len(p) >= 4 and p[1] == "start":
            starts.append((uid, p[2], p[3], float(p[4]) if len(p) > 4 else None))
        elif len(p) >= 2 and p[1] == "ioerr":
            ioerr.append((uid, line.strip()[:200]))
seqs, partial, content = [], 0, set()
raw = open(f"{d}/w.log", errors="replace").read(); nul = raw.count("\x00")
# r3: a zero-filled block (lost data) has no newline, so the next record follows the zeros on the same line: split there
for line in re.sub("\x00+", "\n", raw).splitlines():
    p = line.strip().split(",")
    if len(p) == 3 and p[0].isdigit():
        seqs.append(int(p[0]))
        try: content.add((int(p[0]), round(float(p[1]), 3)))
        except ValueError: pass
    else:
        partial += 1
read_epoch = float(open(f"{d}/read.txt").read().split("=")[1])
fs = set(seqs)
dups = len(seqs) - len(fs)
fmax = max(seqs) if seqs else 0
lost, after_read = [], 0
# r3 (E-15 §13): an ack is present only if a file line has the same seq AND epoch (1 ms). A pod that restarts after a rollback
# continues from the file's last seq and REUSES lost seq numbers with new content, so a seq-only check undercounts the loss.
for n, t, u in acks:
    if (n, round(t, 3)) in content:
        continue
    if n > fmax and t >= read_epoch - 0.5:
        after_read += 1
    else:
        lost.append((n, t, u))
acked = sorted(set(n for n, _, _ in acks))
gaps_in_file = [b for a, b in zip(sorted(fs), sorted(fs)[1:]) if b != a + 1]
ts = sorted(t for _, t, _ in acks)
gap = max(((b - a), a) for a, b in zip(ts, ts[1:])) if len(ts) > 1 else (0, 0)

ev = {}
for line in open(chain, errors="replace"):
    m = re.search(r"qm (stop|start) (\d+) rc=(\d+) t_cmd=([\d.]+) t_ret=([\d.]+)", line)
    if m:
        ev.setdefault(m.group(1), []).append((int(m.group(2)), float(m.group(4)), float(m.group(5)), int(m.group(3))))
# keep only this case's stop/start: the ones inside the watcher window
W = [l.rstrip("\n") for l in open(f"{d}/watch.log", errors="replace")]
w0, w1 = float(W[0].split()[0]), float(W[-1].split()[0])
stop = [e for e in ev.get("stop", []) if w0 <= e[1] <= w1]
start = [e for e in ev.get("start", []) if w0 <= e[1] <= w1]
T0 = stop[0][1] if stop else None

print(f"== {cid}")
print(f"acks {len(acks)} (distinct seq {len(acked)}, max {acked[-1] if acked else 0}) | file lines {len(seqs)} max {fmax} duplicates {dups} non-seq lines {partial} | seq holes in file {len(gaps_in_file)}")
print(f"NUL bytes in the file (zero-filled data) {nul}")
print(f"LOST acked seqs {len(lost)} {lost[:5]} | acks after the file read (excluded) {after_read} | ioerr lines {len(ioerr)} {ioerr[:3]}")
print(f"pod starts: {[(u[:8], h, last) for u, h, last, _ in starts]}")
print(f"longest gap between acks {gap[0]:.2f} s, starting {gap[1]:.2f}" + (f" (T0+{gap[1]-T0:.2f} s)" if T0 else ""))
for e in stop: print(f"qm stop {e[0]} t_cmd {e[1]:.2f} returned +{e[2]-e[1]:.2f} s rc {e[3]}")
for e in start: print(f"qm start {e[0]} t_cmd {e[1]:.2f}" + (f" = T0+{e[1]-T0:.1f} s" if T0 else "") + f" rc {e[3]}")
if T0:
    pre = [t for _, t, _ in acks if t < T0]
    post = [t for _, t, _ in acks if t > T0]
    if pre: print(f"last ack before stop T0{pre[-1]-T0:+.2f} s")
    uids = []
    for n, t, u in sorted(acks, key=lambda x: x[1]):
        if u not in uids: uids.append(u)
    if len(uids) > 1:
        fn = min(t for _, t, u in acks if u != uids[0])
        print(f"first ack from a new pod ({[x for x in uids if x != uids[0]][0][:8]}) T0+{fn-T0:.1f} s = REATTACH TIME")
    elif post:
        print(f"first ack after stop T0+{post[0]-T0:.2f} s (same pod)")


def field(line, k):
    m = re.search(rf"{k}=(.*?)( \| |$)", line)
    return m.group(1).strip() if m else ""


if T0:
    print("timeline (first watcher sample showing each change, s from T0):")
    last = {}
    for line in W:
        t = float(line.split()[0])
        for k in ("node", "pods", "va", "lh", "eng", "rep"):
            v = field(line, k)
            if k == "eng":
                v = re.sub(r"rebuild=.*", lambda m: "rebuild=" + ("yes" if "isRebuilding:true" in m.group(0) or "progress" in m.group(0) else "none"), v)
            if last.get(k) != v:
                if t >= T0 - 5:
                    print(f"  {t-T0:+7.1f} {k}: {v[:230]}")
                last[k] = v
