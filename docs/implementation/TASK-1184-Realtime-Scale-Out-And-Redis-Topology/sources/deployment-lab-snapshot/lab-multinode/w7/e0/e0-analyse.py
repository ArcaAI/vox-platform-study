#!/usr/bin/env python3
"""E-0 analysis: reads /root/e0/<run>/{events,probe,watch}.log (epoch ms) and prints one result row.
usage: e0-analyse.py <run-dir> [...]"""
import sys, os
def load(p):
    return [l.split() for l in open(p) if l.strip() and l.split()[0].isdigit()] if os.path.exists(p) else []
for d in sys.argv[1:]:
    ev = {l[1]: int(l[0]) for l in load(f"{d}/events.log")}
    head = open(f"{d}/events.log").readline().strip()
    probe = [(int(t), c) for t, c, *_ in load(f"{d}/probe.log")]
    watch = [(int(l[0]), l[1], l[2] if len(l) > 2 else "") for l in load(f"{d}/watch.log")]
    off, on = ev["power-off-issued"], ev["power-on-issued"]
    # VIP: longest run of non-401/200 probes after power-off was issued (401 = API alive, anonymous)
    ok = lambda c: c in ("200", "401")
    gaps, start, last_ok = [], None, None
    for t, c in probe:
        if t < off - 5000: last_ok = t; continue
        if not ok(c) and start is None: start = last_ok if last_ok else t
        if ok(c):
            if start is not None: gaps.append((start, t)); start = None
            last_ok = t
    worst = max(gaps, key=lambda g: g[1] - g[0], default=None)
    fails = sum(1 for t, c in probe if t >= off and not ok(c))
    notready = next((t for t, s, h in watch if t > off and s != "True"), None)
    ready = next((t for t, s, h in watch if t > on and s == "True"), None)
    holders = []
    for t, s, h in watch:
        if not holders or holders[-1][1] != h: holders.append((t, h))
    s = lambda a, b: f"{(b - a) / 1000:.1f}" if a and b else "n/a"
    print(f"{d}: {head}")
    print(f"  power-off issued -> complete: {s(off, ev['power-off-complete'])} s")
    print(f"  VIP worst outage: {s(*worst) if worst else '0.0'} s (failed probes: {fails}, gaps: {len(gaps)})")
    print(f"  power-off issued -> NotReady seen: {s(off, notready)} s ; power-off complete -> NotReady: {s(ev['power-off-complete'], notready)} s")
    print(f"  power-on issued -> guest agent: {s(on, ev.get('guest-agent-up'))} s ; power-on issued -> Ready: {s(on, ready)} s")
    print(f"  NotReady -> Ready (wall): {s(notready, ready)} s")
    print(f"  VIP holder timeline: " + ", ".join(f"{h}@{(t - off) / 1000:+.1f}s" for t, h in holders))
