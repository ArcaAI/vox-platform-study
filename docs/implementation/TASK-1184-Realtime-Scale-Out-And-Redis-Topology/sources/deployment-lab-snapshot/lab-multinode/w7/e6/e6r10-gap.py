#!/usr/bin/env python3
"""TASK-1184 E-6 r10 (§18.5): does the acked loss fit in the promoted-behind gap? usage: e6r10-gap.py <run-dir>...
From watch.txt (the old primary's samples, ~1 s): replication bytes/s and XADD calls/s over the 30 s before the stop, so
bytes per XADD (all replicated traffic divided by XADDs: an upper bound for one frame's share). From valkey.log: X and Y
(as e6r7-offsets.py). gap_frames = (Y - X) / bytes_per_xadd, gap_s = (Y - X) / bytes_per_s. From verify.json + probe.json:
each lost frame's send time by the probe's frame clock (firstFrameAt + 80 ms x (seq - 1); a session that buffered while
disconnected sent later than this), against the stop."""
import calendar, json, re, sys, time


def lt(l):
    m = re.search(r"(\d+ \w{3} \d{4} \d\d:\d\d:\d\d\.\d+)", l)
    if not m: return None
    a, f = m.group(1).rsplit(".", 1)
    return calendar.timegm(time.strptime(a, "%d %b %Y %H:%M:%S")) + float("0." + f)


for d in sys.argv[1:]:
    ev = [l.rstrip("\n") for l in open(f"{d}/events.log")]
    K = next(float(l.split()[0]) for l in ev if " kill vmstop " in l)
    lagat = next((float(l.split()[0]) for l in ev if " lag-applied " in l), None)
    vic = re.search(r"victim (\S+)", "\n".join(ev)).group(1); vv = "V" + vic[-1]
    rows = []
    for l in open(f"{d}/watch.txt", errors="replace"):
        p = l.split()
        if len(p) > 2 and p[1] == vv and "role:master" in l:
            mo = re.search(r"master_repl_offset:(\d+)", l); xa = re.search(r"xadd=calls=(\d+)", l)
            sl = dict(re.findall(r"ip=(hope-valkey-\d)[^,]*,port=\d+,state=\w+,offset=(\d+)", l))
            if mo and xa: rows.append((float(p[0]), int(mo.group(1)), int(xa.group(1)), sl))
    w = [r for r in rows if K - 30 <= r[0] <= K]
    bps = (w[-1][1] - w[0][1]) / (w[-1][0] - w[0][0]); xps = (w[-1][2] - w[0][2]) / (w[-1][0] - w[0][0]); bpx = bps / xps
    VL = [l for l in open(f"{d}/valkey.log", errors="replace") if (lt(l) or 0) >= K - 1]
    X = next((int(m.group(1)) for l in VL if (m := re.search(r"valid up to offset:? (\d+)", l))), None)
    whox = next((l.split()[0] for l in VL if re.search(r"valid up to offset", l)), None)
    Y = next((int(m.group(1)) for l in VL if (m := re.search(r"Trying a partial resynchronization \(request \w+:(\d+)\)", l)) and l.split()[0] not in (whox, vv, vv + "-prev")), None)
    full = [l.strip()[:160] for l in VL if re.search(r"Partial resynchronization not possible|Full resync from master|MASTER <-> REPLICA sync: Finished", l)]
    print(f"== {d}: stop {K:.3f}; lag applied T{(lagat - K) if lagat else float('nan'):+.1f} s; victim {vic}")
    print(f"  old primary, 30 s before the stop: {bps/1e6:.2f} MB/s replicated, {xps:.0f} XADD/s -> {bpx:.0f} B per XADD (upper bound per frame)")
    if w and w[-1][3]:
        print(f"  last primary sample T{w[-1][0]-K:+.2f} s: master_repl_offset {w[-1][1]}; replica acked offsets " + ", ".join(f"{k} {w[-1][1]-int(v):,} B behind" for k, v in sorted(w[-1][3].items())))
    lost = sum(s.get("acked_missing", 0) for s in json.load(open(f"{d}/verify.json"))["sessions"])
    if X is None or Y is None:
        print(f"  X {X} Y {Y}: gap undetermined; lost {lost}"); continue
    g = Y - X
    print(f"  X {X} Y {Y}: Y - X = {g:,} B = {g/bps:.1f} s of replication = {g/bpx:,.0f} XADDs at {bpx:.0f} B")
    print(f"  acked frames lost {lost:,}: x {bpx:.0f} B = {lost*bpx:,.0f} B {'<=' if lost*bpx <= g else '>'} Y - X ({lost*bpx/g:.0%} of the gap)")
    for l in full[:4]: print("   ", l)
    P = {s["sessionId"]: s for s in json.load(open(f"{d}/probe.json"))["sessions"]}
    ts = []; heads = 0
    for s in json.load(open(f"{d}/verify.json"))["sessions"]:
        if not s.get("acked_missing"): continue
        p = P.get(s["sessionId"]); ff = p and p.get("firstFrameAt")
        if s.get("acked_missing_head"): heads += 1
        for q in s.get("acked_missing_sample", []):
            if ff: ts.append(ff / 1e3 + 0.08 * (q - 1) - K)
    if ts:
        ts.sort(); n = len(ts); inwin = sum(1 for t in ts if -g / bps - 1 <= t <= 1)
        print(f"  lost-frame send times (frame clock, {n} sampled seqs): min T{ts[0]:+.1f} p5 T{ts[int(n*.05)]:+.1f} p50 T{ts[n//2]:+.1f} p95 T{ts[int(n*.95)]:+.1f} max T{ts[-1]:+.1f} s;"
              f" in [T-{g/bps:.1f}-1, T+1]: {inwin} ({inwin/n:.0%}); sessions with head loss {heads}")
