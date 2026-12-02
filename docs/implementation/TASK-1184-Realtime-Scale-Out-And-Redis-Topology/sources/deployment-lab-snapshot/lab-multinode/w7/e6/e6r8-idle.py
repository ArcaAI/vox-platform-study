#!/usr/bin/env python3
"""TASK-1184 E-6 r8 idle-session analysis (E-6 §14.4). usage: e6r8-idle.py <run-dir>...
Idle session: every frame it sent was acked by T0 + 2 s (maxAck == framesSent; the VM dies ~0.9 s after qm stop), so nothing it sends after T0
can reveal a dead gateway -- only the OD-W7-60 idle ping can. 'On the dead pod' = its socket closes after T0, read from BOTH the raw
'closes' AND the SDK's 'sdkCloses' (a 4504 ping/ack-stall close is a LOCAL close: the SDK fails the socket itself, so it appears in
sdkCloses only -- the first r8 version read raw closes only and scored 0 dead-pod sessions; corrected 2026-11-28, E-6 §15.9).
Per such session: unanswered pings (no pong within 5 s), detect = first close after T0 (raw or SDK, with its code), ping->close
delay, resume = first 'resumed' after T0, the gateway's priorOwner for that resume (api-trail.txt.gz), and the verifier's
acked-missing for it."""
import bisect, datetime, gzip, json, re, sys


def rel(x, t0):
    return round(x / 1e3 - t0, 2)


for d in sys.argv[1:]:
    ev = [l.rstrip("\n") for l in open(f"{d}/events.log")]
    T0 = next(float(l.split()[0]) for l in ev if " kill vmstop " in l)
    P = json.load(open(f"{d}/probe.json"))["sessions"]
    V = {s["sessionId"]: s for s in json.load(open(f"{d}/verify.json"))["sessions"]}
    pods = [l for l in ev if l.startswith("pods-before:") and "hope-api" in l]
    print(f"== {d.rstrip('/').split('/')[-1]}: T0 {T0:.3f}; api pods before: {[p.split(': ',1)[1] for p in pods]}")
    idle = [s for s in P if s["framesSent"] and s["maxAck"] >= s["framesSent"] and s["lastAckAt"] and s["lastAckAt"] / 1e3 < T0 + 2]  # the old VM runs ~0.9 s after qm stop (r7 §13.4)
    allc = lambda s: sorted([dict(c, src="raw") for c in s["closes"]] + [dict(c, src="sdk") for c in (s.get("sdkCloses") or [])], key=lambda c: c["t"])
    dead = [s for s in idle if any(c["t"] / 1e3 > T0 for c in allc(s))]
    owner = {}
    try:
        for l in gzip.open(f"{d}/api-trail.txt.gz", "rt", errors="replace"):
            if '"priorOwner"' not in l: continue
            m = re.search(r'"timestamp":"([^"]+)".*"sessionId":"([^"]+)".*"priorOwner":"([^":]+)', l)
            if not m: continue
            t = datetime.datetime.fromisoformat(m.group(1).replace("Z", "+00:00")).timestamp()
            if t > T0: owner.setdefault(m.group(2), (round(t - T0, 1), m.group(3).rsplit("-", 1)[-1]))
    except FileNotFoundError:
        pass
    live = [s for s in idle if s not in dead]
    lost_all = sum(v.get("acked_missing", 0) for v in V.values())
    print(f"  sessions {len(P)}; idle at the stop {len(idle)}: on the dead pod (closed after T0) {len(dead)}, stayed connected {len(live)}; acked missing (all sessions) {lost_all}")
    det, res = [], []
    for s in sorted(dead, key=lambda x: x["startedAt"]):
        c = [x for x in allc(s) if x["t"] / 1e3 > T0][0]
        po_s = sorted(s.get("pongs", []))
        un = [p for p in s.get("pings", []) if p / 1e3 > T0 - 5 and not ((i := bisect.bisect_left(po_s, p)) < len(po_s) and po_s[i] - p < 5000)]
        gap = round((c["t"] - un[0]) / 1e3, 2) if un and un[0] < c["t"] else None
        r = [x for x in s["resumes"] if x / 1e3 > T0]
        v = V.get(s["sessionId"], {})
        dt = c["t"] / 1e3 - T0; det.append(dt)
        rt = (r[0] / 1e3 - T0) if r else None
        if rt is not None: res.append(rt)
        print(f"  {s['sessionId'][:13]} lastAck T{rel(s['lastAckAt'], T0):+.1f} | unanswered ping T{'%+.1f' % rel(un[0], T0) if un else ' none'} | detect T+{dt:.1f} s {c['src']} {c.get('code')} (ping->close {gap} s)"
              f" | resume {'T+%.1f s' % rt if rt is not None else 'NONE'} priorOwner {owner.get(s['sessionId'], ('?', '?'))[1]} | acked {v.get('maxAck')} missing {v.get('acked_missing')} empty {v.get('present') == 0}")
    if det:
        print(f"  detect s: min {min(det):.1f} max {max(det):.1f}; resume s: " + (f"min {min(res):.1f} max {max(res):.1f} (n={len(res)})" if res else "none"))
    for s in live[:3]:
        print(f"  (connected idle) {s['sessionId'][:13]} lastAck T{rel(s['lastAckAt'], T0):+.1f} pings after T0 {len([x for x in s.get('pings', []) if x / 1e3 > T0])} pongs after T0 {len([x for x in s.get('pongs', []) if x / 1e3 > T0])} missing {V.get(s['sessionId'], {}).get('acked_missing')}")
