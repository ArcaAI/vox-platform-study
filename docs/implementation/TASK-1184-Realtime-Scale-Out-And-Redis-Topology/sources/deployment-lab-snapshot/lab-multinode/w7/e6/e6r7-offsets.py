#!/usr/bin/env python3
"""TASK-1184 E-6 r7: replica offsets at a VM stop and the F-E6-9 classification (E-6 §12.4).
usage: e6r7-offsets.py <run-dir>   (run dir from e6-case.sh, with offsets.tgz extracted into <run-dir>/off/)
X = the promoted replica's 'valid up to offset' (its old-primary history ends there), Y = the other replica's partial-resync
request offset to the new primary. level: Y == X; promoted-ahead: Y < X; promoted-behind: Y > X (the other replica held Y-X bytes
the new primary never got). Also prints the last 100 ms samples before the stop, and Sentinel's view before +selected-slave."""
import calendar, glob, os, re, sys, time

def lt(l):
    m = re.search(r"(\d+ \w{3} \d{4} \d\d:\d\d:\d\d\.\d+)", l)
    if not m: return None
    a, f = m.group(1).rsplit(".", 1)
    return calendar.timegm(time.strptime(a, "%d %b %Y %H:%M:%S")) + float("0." + f)


d = sys.argv[1]
ev = [l.rstrip("\n") for l in open(f"{d}/events.log")]
K = next(float(l.split()[0]) for l in ev if " kill vmstop " in l)
victim = re.search(r"victim (\S+)", "\n".join(ev)).group(1)
print(f"== {os.path.basename(d.rstrip('/'))}: kill epoch {K:.3f}, victim (old primary) {victim}")

# 100 ms samples
S = {}
for f in sorted(glob.glob(f"{d}/off/*/off-V*.log")) + sorted(glob.glob(f"{d}/off/off-V*.log")):
    v = re.search(r"off-(V\d)\.log", f).group(1)
    rows = []
    for l in open(f, errors="replace"):
        p = l.split()
        if len(p) < 2 or not re.match(r"^\d+\.\d+$", p[0]) or p[1] == "exec-ended":
            continue
        g = lambda k: (re.search(k, l).group(1) if re.search(k, l) else None)
        rows.append(dict(t=float(p[0]), role=g(r"role:(\w+)"), mro=g(r"master_repl_offset:(\d+)"), sro=g(r"slave_repl_offset:(\d+)"),
                         link=g(r"master_link_status:(\w+)"), sl=re.findall(r"slave\d+:ip=([^.,]+)[^,]*,port=\d+,state=(\w+),offset=(\d+),lag=(\d+)", l)))
    S[v] = rows
pod = lambda v: "hope-valkey-" + v[1]
for v, rows in sorted(S.items()):
    pre = [r for r in rows if r["t"] <= K]
    post = [r for r in rows if K < r["t"] <= K + 15]
    if not pre:
        print(f"  {pod(v)}: no sample before the stop"); continue
    r = pre[-1]
    s = f"  {pod(v)} last sample T{r['t']-K:+.2f} s role={r['role']} master_repl_offset={r['mro']} slave_repl_offset={r['sro']} link={r['link']}"
    if r["sl"]:
        s += " | replicas: " + " ".join(f"{a}:{b} off={c} lag={e}" for a, b, c, e in r["sl"])
    print(s)
    if r["role"] == "slave" and post:
        fin = []
        for x in post:
            if x["role"] != "slave" or not x["sro"] or x["link"] != "up": break
            fin.append(x)
        if fin:
            print(f"    after the stop, still replicating the old primary: slave_repl_offset max {max(int(x['sro']) for x in fin)} (last T{fin[-1]['t']-K:+.2f} s, link {fin[-1]['link']})")
        roles = [(round(x["t"] - K, 2), x["role"]) for x in post]
        ch = [roles[0]] + [roles[i] for i in range(1, len(roles)) if roles[i][1] != roles[i - 1][1]]
        print(f"    role changes T+: {ch}")
    print(f"    samples: {len(pre)} before, last 1 s before: {sum(1 for x in pre if x['t'] > K-1)}; after: {sum(1 for x in rows if x['t'] > K)}")

# Sentinel view before +selected-slave
sel = None
for l in open(f"{d}/sentinel.log", errors="replace"):
    if "+selected-slave" in l and (lt(l) or 0) >= K - 1:
        m = re.search(r"(\d+ \w+ \d{4} \d\d:\d\d:\d\d\.\d+)", l)
        sel = l.strip()[:200]; break
print(f"  sentinel: {sel}")
sv = []
for f in glob.glob(f"{d}/off/*/sentinel-view.log") + glob.glob(f"{d}/off/sentinel-view.log"):
    for l in open(f, errors="replace"):
        p = l.split(None, 1)
        if len(p) < 2: continue
        t = float(p[0]); items = p[1].split()
        reps = []; cur = None
        for i in range(0, len(items) - 1, 2):
            k, v = items[i], items[i + 1]
            if k == "name":
                cur = {}; reps.append(cur)
            if cur is not None: cur.setdefault(k, v)
        reps = [(r.get("name", "?").split(".")[0], r.get("slave-repl-offset"), r.get("slave-priority"), r.get("flags")) for r in reps]
        sv.append((t, reps))
for t, reps in [x for x in sv if K - 1.5 <= x[0] <= K + 8]:
    print(f"  sentinel view T{t-K:+.2f}: {reps}")

# X and Y from the Valkey logs
X = Y = None; who_x = who_y = None; out = []
VL = [l for l in open(f"{d}/valkey.log", errors="replace") if (lt(l) or 0) >= K - 1]
for l in VL:
    m = re.search(r"valid up to offset:? (\d+)", l)
    if m and X is None:
        X, who_x = int(m.group(1)), l.split()[0]
for l in VL:
    m = re.search(r"Trying a partial resynchronization \(request \w+:(\d+)\)", l)
    if m and Y is None and l.split()[0] not in (who_x, "V" + victim[-1], "V" + victim[-1] + "-prev"):
        Y, who_y = int(m.group(1)), l.split()[0]
    if re.search(r"Successful partial resynchronization|Partial resynchronization not possible|Full resync from master|MASTER <-> REPLICA sync: Finished|accepted. Sending \d+ bytes of backlog|Bad file format|Done loading RDB|DB loaded from (append only file|disk)", l):
        out.append(l.strip()[:220])
print(f"  X (promoted {who_x}, old history valid up to) = {X}")
print(f"  Y ({who_y} partial-resync request)            = {Y}")
if X is not None and Y is not None:
    c = "level" if Y == X else ("promoted-ahead" if Y < X else "PROMOTED-BEHIND")
    print(f"  CLASS: {c}  (Y - X = {Y - X} bytes)")
else:
    print("  CLASS: undetermined (X or Y not found in valkey.log)")
for l in out[:14]:
    print("   ", l)
