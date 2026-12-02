#!/usr/bin/env python3
"""TASK-1184 E-6 r13 (§24.3): peak unacked frames per session from the r13 probe's 1 s samples. usage: e6r13-unacked.py <run-dir>...
probe.json per session: uaT0 (first frame, ms), ua[i] = framesSent - maxAck at uaT0 + (i+1) s (what the SDK replay ring holds),
bl[i] = the probe's gated backlog (frames not yet handed to the SDK while disconnected). L = lag-applied, T0 = qm stop (events.log).
Window W = [L, T0+60]. Ring = 3 840 000 B = 1 500 frames of 80 ms (old ring 750). Reports p50/p95/p99/max of each session's peak
in W (frames and seconds), the time of the peak, sessions over the old 750-frame ring, and the overall unackedPeak."""
import json, sys
FR = 0.08
for d in sys.argv[1:]:
    ev = [l for l in open(f"{d}/events.log")]
    K = next(float(l.split()[0]) for l in ev if " kill vmstop " in l); L = next(float(l.split()[0]) for l in ev if " lag-applied " in l)
    P = json.load(open(f"{d}/probe.json"))["sessions"]
    pk, at, blpk, over, n = [], [], [], 0, 0
    for s in P:
        if not s.get("ua"): continue
        t0 = s["uaT0"] / 1e3; best = (0, None); bb = 0
        for i, u in enumerate(s["ua"]):
            t = t0 + i + 1
            if L <= t <= K + 60:
                if u > best[0]: best = (u, t)
                bb = max(bb, s["bl"][i] if i < len(s.get("bl", [])) else 0)
        if best[1] is None: continue
        n += 1; pk.append(best[0]); at.append(best[1] - K); blpk.append(bb); over += best[0] > 750
    q = lambda v, p: sorted(v)[min(len(v) - 1, int(len(v) * p))]
    ov = max(((s.get("unackedPeak") or {}).get("n", 0), s["sessionId"]) for s in P)
    print(f"== {d.rstrip('/').split('/')[-1]}: window [L, T0+60] = [T{L-K:+.1f}, T+60] s; {n} sessions sampled in it")
    print(f"  peak unacked per session: p50 {q(pk,.5)} / p95 {q(pk,.95)} / p99 {q(pk,.99)} / max {max(pk)} frames"
          f" = {q(pk,.5)*FR:.1f} / {q(pk,.95)*FR:.1f} / {q(pk,.99)*FR:.1f} / {max(pk)*FR:.1f} s; ring 1 500 frames (120 s): max is {max(pk)/1500:.0%} of it")
    print(f"  sessions whose peak exceeded the old 750-frame (60 s) ring: {over}")
    print(f"  time of the peak vs T0: p5 T{q(at,.05):+.0f} / p50 T{q(at,.5):+.0f} / p95 T{q(at,.95):+.0f} s")
    print(f"  probe backlog (gated, not in the ring) peak per session: p50 {q(blpk,.5)} / p95 {q(blpk,.95)} / max {max(blpk)} frames")
    print(f"  overall unackedPeak (whole run): {ov[0]} frames ({ov[0]*FR:.1f} s), session {ov[1][:13]}")
