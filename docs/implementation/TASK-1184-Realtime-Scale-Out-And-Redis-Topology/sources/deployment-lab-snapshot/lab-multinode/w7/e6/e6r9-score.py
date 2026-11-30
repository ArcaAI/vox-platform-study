#!/usr/bin/env python3
"""TASK-1184 E-6 r9 scoring (E-6 §16.4/§16.5). usage: e6r9-score.py <run-dir>...
Per run: acked missing (head / interior, from verify.json), AUDIO_REPLAY_LOST events (probe `replayLost`), close codes after T0
(raw with reason, and SDK), 1013 SESSION_STORE_UNAVAILABLE count (raw close reason), and from api-trail.txt.gz the claim-failure,
'Resume skips' and SESSION_STORE_UNAVAILABLE lines. Idle sessions on the dead pod (raw + sdkCloses, as e6r8-idle.py): detect from
the session's LAST INBOUND FRAME (max of lastAckAt and pongs before the close; bar <= 26 s, orchestrator 2026-11-28) and from the
stop, resume from the stop (bar <= 35 s), priorOwner, acked missing."""
import bisect, collections, datetime, gzip, json, re, sys


def ep(ts):
    return datetime.datetime.fromisoformat(ts.replace("Z", "+00:00")).timestamp()


for d in sys.argv[1:]:
    ev = [l.rstrip("\n") for l in open(f"{d}/events.log")]
    T0 = next(float(l.split()[0]) for l in ev if " kill vmstop " in l)
    P = json.load(open(f"{d}/probe.json"))["sessions"]
    VJ = json.load(open(f"{d}/verify.json"))
    V = {s["sessionId"]: s for s in VJ["sessions"]}
    name = d.rstrip("/").split("/")[-1]
    print(f"== {name}: T0 {T0:.3f}; sessions {len(P)}")
    # loss
    lost = sum(v.get("acked_missing", 0) for v in V.values())
    lossy = [k for k, v in V.items() if v.get("acked_missing", 0)]
    t = VJ.get("total", {})
    print(f"  acked missing {lost} in {len(lossy)} sessions; head / interior {t.get('acked_missing_head')} / {t.get('acked_missing_interior')}")
    for k in [x for x in VJ if x != "sessions"]:
        print(f"    verify.{k} = {json.dumps(VJ[k])[:300]}")
    # replay lost
    rl = [(s["sessionId"], x) for s in P for x in (s.get("replayLost") or [])]
    print(f"  AUDIO_REPLAY_LOST: {len(rl)} events in {len({a for a, _ in rl})} sessions")
    for sid, x in rl[:20]:
        m = re.search(r"frames (\d+)\D+(\d+) were dropped", x["message"])
        print(f"    {sid[:13]} T{x['t']/1e3-T0:+.1f} s range {m.groups() if m else '?'} missing {V.get(sid, {}).get('acked_missing')}")
    # closes
    raw = collections.Counter()
    for s in P:
        for c in s["closes"]:
            if c["t"] / 1e3 > T0:
                rs = c.get("reason") or ""
                tag = "SESSION_STORE_UNAVAILABLE" if "SESSION_STORE_UNAVAILABLE" in rs else (rs[:40] if rs else "")
                raw[(c.get("code"), tag)] += 1
    sdk = collections.Counter(c.get("code") for s in P for c in (s.get("sdkCloses") or []) if c["t"] / 1e3 > T0)
    print(f"  raw closes after T0 (code, reason): {dict(raw)}")
    print(f"  SDK closes after T0: {dict(sdk)}")
    print(f"  1013 SESSION_STORE_UNAVAILABLE (raw reason): {sum(n for (c, t), n in raw.items() if t == 'SESSION_STORE_UNAVAILABLE')}")
    # api trail
    cnt = collections.Counter(); owner = {}
    try:
        for l in gzip.open(f"{d}/api-trail.txt.gz", "rt", errors="replace"):
            if "Session-state claim failed" in l: cnt["claim failed"] += 1
            if "Command timed out" in l: cnt["Command timed out"] += 1
            if "Resume skips" in l: cnt["Resume skips"] += 1
            if "SESSION_STORE_UNAVAILABLE" in l or "Stream session store is unavailable" in l: cnt["store-unavailable lines"] += 1
            if "Resume rejected" in l: cnt["Resume rejected"] += 1
            if '"priorOwner"' in l:
                m = re.search(r'"timestamp":"([^"]+)".*"sessionId":"([^"]+)".*"priorOwner":"([^":]+)', l)
                if m and ep(m.group(1)) > T0:
                    owner.setdefault(m.group(2), m.group(3).rsplit("-", 1)[-1])
    except FileNotFoundError:
        cnt["api-trail missing"] = 1
    print(f"  api trail: {dict(cnt)}")
    # idle on the dead pod
    allc = lambda s: sorted([dict(c, src="raw") for c in s["closes"]] + [dict(c, src="sdk") for c in (s.get("sdkCloses") or [])], key=lambda c: c["t"])
    idle = [s for s in P if s["framesSent"] and s["maxAck"] >= s["framesSent"] and s["lastAckAt"] and s["lastAckAt"] / 1e3 < T0 + 2]
    dead = [s for s in idle if any(c["t"] / 1e3 > T0 for c in allc(s))]
    print(f"  idle at the stop {len(idle)}: on the dead pod {len(dead)}, stayed connected {len(idle) - len(dead)}; acked missing in idle sessions {sum(V.get(s['sessionId'], {}).get('acked_missing', 0) for s in idle)}")
    worst_li = worst_res = 0; fails = []
    for s in sorted(dead, key=lambda x: x["startedAt"]):
        c = [x for x in allc(s) if x["t"] / 1e3 > T0][0]
        last_in = max([s["lastAckAt"]] + [p for p in s.get("pongs", []) if p < c["t"]])
        po = sorted(s.get("pongs", []))
        un = [p for p in s.get("pings", []) if p / 1e3 > T0 - 5 and not ((i := bisect.bisect_left(po, p)) < len(po) and po[i] - p < 5000)]
        r = [x for x in s["resumes"] if x / 1e3 > T0]
        d_li = (c["t"] - last_in) / 1e3; d_t0 = c["t"] / 1e3 - T0; rt = (r[0] / 1e3 - T0) if r else None
        worst_li = max(worst_li, d_li); worst_res = max(worst_res, rt or 999)
        ok = d_li <= 26 and rt is not None and rt <= 35
        if not ok: fails.append(s["sessionId"][:13])
        print(f"    {s['sessionId'][:13]} lastIn T{last_in/1e3-T0:+.1f} unanswered ping {'T%+.1f' % (un[0]/1e3-T0) if un else '-'} | close {c['src']} {c.get('code')} T+{d_t0:.1f} s"
              f" = lastIn+{d_li:.1f} s | resume {'T+%.1f' % rt if rt is not None else 'NONE'} | priorOwner {owner.get(s['sessionId'], '?')} | missing {V.get(s['sessionId'], {}).get('acked_missing')} {'ok' if ok else 'BAR FAIL'}")
    if dead:
        print(f"  idle bars: max detect from last inbound {worst_li:.1f} s (<= 26), max resume {worst_res:.1f} s (<= 35); failing {fails}")
    print(f"  PASS LINE: {'PASS' if lost == 0 and not rl else 'FAIL'} (acked missing {lost}, AUDIO_REPLAY_LOST {len(rl)})")
