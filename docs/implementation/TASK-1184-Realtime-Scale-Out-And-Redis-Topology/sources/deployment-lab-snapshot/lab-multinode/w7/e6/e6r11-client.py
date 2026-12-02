#!/usr/bin/env python3
"""TASK-1184 E-6 r11 (§20.4 + the orchestrator's 60 s ask): client and gateway-log view of the ack stall. usage: e6r11-client.py <run-dir>...
L = lag-applied, T0 = qm stop. From probe.json (r9 probe; it has NO ack timeline, only maxAck / ackCount / lastAckAt):
  SDK 4504 (ack-stall) closes and resumes in [L, T0] and [T0, T0+60]: each 4504 means >= 10 s without an ack on that socket;
  `replayLost` (AUDIO_REPLAY_LOST) events with their time after L.
From api-trail.txt.gz: the gateway's rate-limited WARN 'Audio ack lag is high' (fires at > 5 s, at most once per 30 s per session
per socket): per session the max lagSeconds and the last unackedFrames before T0. Because of the 30 s rate limit and because a
resumed socket's tracker restarts, the max is a LOWER bound on the session's real no-ack span. Sessions above 30 s and 60 s
are counted on that bound."""
import datetime, gzip, json, re, sys


def ep(ts):
    return datetime.datetime.fromisoformat(ts.replace("Z", "+00:00")).timestamp()


for d in sys.argv[1:]:
    ev = [l.rstrip("\n") for l in open(f"{d}/events.log")]
    K = next(float(l.split()[0]) for l in ev if " kill vmstop " in l)
    L = next((float(l.split()[0]) for l in ev if " lag-applied " in l), None)
    P = json.load(open(f"{d}/probe.json"))["sessions"]
    print(f"== {d.rstrip('/').split('/')[-1]}: lag applied T{L-K:+.1f} s, stop T0; sessions {len(P)}")
    for name, a, b in (("lag [L, T0]", L, K), ("post [T0, T0+60]", K, K + 60)):
        c = [x["t"] / 1e3 for s in P for x in (s.get("sdkCloses") or []) if x.get("code") == 4504 and a < x["t"] / 1e3 <= b]
        ss = {s["sessionId"] for s in P for x in (s.get("sdkCloses") or []) if x.get("code") == 4504 and a < x["t"] / 1e3 <= b}
        r = [x / 1e3 for s in P for x in s["resumes"] if a < x / 1e3 <= b]
        first = f"; first at L+{min(c)-L:.1f} s, p50 L+{sorted(c)[len(c)//2]-L:.1f} s" if c else ""
        print(f"  {name}: SDK 4504 closes {len(c)} in {len(ss)} sessions{first}; resumes {len(r)}")
    rl = sorted((x["t"] / 1e3, s["sessionId"], x["message"]) for s in P for x in (s.get("replayLost") or []))
    print(f"  AUDIO_REPLAY_LOST: {len(rl)} events in {len({b for _, b, _ in rl})} sessions" + (f"; first at L+{rl[0][0]-L:.1f} s (T{rl[0][0]-K:+.1f} s)" if rl else ""))
    for t, sid, m in rl[:10]:
        mm = re.search(r"frames (\d+)\D+(\d+) were dropped", m)
        print(f"    {sid[:13]} L+{t-L:.1f} s range {mm.groups() if mm else '?'}")
    mx, last = {}, {}
    n = 0
    for l in gzip.open(f"{d}/api-trail.txt.gz", "rt", errors="replace"):
        if "Audio ack lag is high" not in l: continue
        m = re.search(r'"timestamp":"([^"]+)".*"sessionId":"([^"]+)".*"lagSeconds":([\d.]+),"unackedFrames":(\d+)', l)
        if not m: continue
        t = ep(m.group(1)); sid = m.group(2); lag = float(m.group(3)); n += 1
        if L - 5 <= t <= K + 120: mx[sid] = max(mx.get(sid, 0), lag)
        if L <= t <= K: last[sid] = int(m.group(4))
    v = sorted(mx.values())
    print(f"  gateway 'ack lag is high' WARNs in [L-5, T0+120]: {n} lines total in the trail, {len(mx)} sessions;"
          + (f" max lagSeconds per session p50 {v[len(v)//2]:.1f} / p95 {v[int(len(v)*.95)]:.1f} / max {v[-1]:.1f} s; sessions > 30 s {sum(1 for x in v if x > 30)}, > 60 s {sum(1 for x in v if x > 60)} (lower bound)" if v else ""))
    if last:
        print(f"  unacked frames at the last WARN before T0 (per session, on that socket): {len(last)} sessions, sum {sum(last.values())}, max {max(last.values())}")
