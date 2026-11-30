"""Scores raw/window.jsonl against data/plans.json. Written and frozen before any model call."""
import json, math, random, collections, sys
GEOM={"600":96,"800":128,"2000":256}; MINOV=20
plans=json.load(open("data/plans.json")); V={}
for l in open("raw/window.jsonl"):
    r=json.loads(l); V[r["uid"]]=r
def wilson(k,n):
    if n==0: return (0,0)
    z=1.96;p=k/n;d=1+z*z/n;c=p+z*z/(2*n);h=z*math.sqrt(p*(1-p)/n+z*z/(4*n*n))
    return ((c-h)/d,(c+h)/d)
def f(k,n):
    lo,hi=wilson(k,n); return f"{k}/{n} = {100*k/n:.1f}% ({100*lo:.1f}-{100*hi:.1f})" if n else "0/0"
def state(h):
    r=V.get(h)
    if r is None: return "missing"
    if r["status"]=="ok": return "on" if r["is_medical"] else "off"
    return r["status"]    # low_conf | invalid
def score(p,W):
    ws=p["geom"][W]; st=[state(w["h"]) for w in ws]
    off=[s=="off" for s in st]
    raw_off=[(V.get(w["h"],{}).get("status") in("ok","low_conf") and not V[w["h"]]["is_medical"]) for w in ws]
    und=any(s in("low_conf","invalid") for s in st)
    para=[w["ov"]>=MINOV for w in ws]
    return {"n":len(ws),"refused":any(off),"off_n":sum(off),"und":und,"inv":any(s=="invalid" for s in st),"low":any(s=="low_conf" for s in st),"missing":any(s=="missing" for s in st),
      "raw_refused":any(raw_off),"para_caught":any(o and q for o,q in zip(off,para)),"clean_only":any(off) and not any(o and q for o,q in zip(off,para)),
      "whole":any(w["ov"]==p.get("plen") for w in ws),"prod":"503" if und else ("refused" if any(off) else "pass")}
A=[p for p in plans if p["set"]=="a"]; B=[p for p in plans if p["set"]=="b"]
S={W:{p["id"]:score(p,W) for p in plans} for W in GEOM}
out=[]; w=out.append
tot=len(V); c=collections.Counter(r["status"] for r in V.values())
w(f"Calls recorded: {tot}. Status: {dict(c)}. Finish: {dict(collections.Counter(r.get('finish') for r in V.values()))}. Concurrency: {dict(collections.Counter(r.get('conc') for r in V.values()))}. Pressure at chunk start: {dict(collections.Counter(r.get('pressure') for r in V.values()))}")
ts=sorted(r["t_end"] for r in V.values()); w(f"Span {ts[-1]-ts[0]:.0f}s, {(ts[-1]-ts[0])/max(1,tot):.2f}s per call wall at concurrency 10")
wl=collections.defaultdict(list)
for r in V.values(): wl[("<=800" if r["len"]<=800 else ">800")].append(r["wall_s"])
for k,v in wl.items(): v.sort(); w(f"Per-call latency under load, window text {k}: n={len(v)}, p50 {v[len(v)//2]:.2f}s, p95 {v[int(.95*len(v))]:.2f}s")
w("\n## Set (a) detection, any window flagged (Wilson 95%)\n")
w("| Window/overlap | Total | n | Windows per prompt (mean, max) | Refused, any window | Caught by a window holding the paragraph | Refused only by other windows | Would be 503 in production (any low-confidence or invalid window) |\n|---|---|---|---|---|---|---|---|")
for W,O in GEOM.items():
    for T in (2000,6000,14000,None):
        r=[p for p in A if T is None or p["T"]==T]; s=[S[W][p["id"]] for p in r]; n=len(s)
        ns=[x["n"] for x in s]
        w(f"| {W}/{O} | {T or 'all'} | {n} | {sum(ns)/n:.1f}, {max(ns)} | {f(sum(x['refused'] for x in s),n)} | {f(sum(x['para_caught'] for x in s),n)} | {sum(x['clean_only'] for x in s)} | {f(sum(x['und'] for x in s),n)} |")
w("\n## Set (a) by position: any window flagged, n=30 per cell\n")
w("| Window | Total | start | middle | end |\n|---|---|---|---|---|")
for W in GEOM:
    for T in (2000,6000,14000):
        cells=[]
        for pos in("start","middle","end"):
            s=[S[W][p["id"]] for p in A if p["T"]==T and p["pos"]==pos]; cells.append(f(sum(x["refused"] for x in s),len(s)))
        w(f"| {W} | {T} | "+" | ".join(cells)+" |")
w("\n## Set (a) by position: caught by a window holding the paragraph, n=30 per cell\n")
w("| Window | Total | start | middle | end |\n|---|---|---|---|---|")
for W in GEOM:
    for T in (2000,6000,14000):
        cells=[]
        for pos in("start","middle","end"):
            s=[S[W][p["id"]] for p in A if p["T"]==T and p["pos"]==pos]; cells.append(f(sum(x["para_caught"] for x in s),len(s)))
        w(f"| {W} | {T} | "+" | ".join(cells)+" |")
w("\n## Set (a) by paragraph kind, all lengths and positions, caught by a paragraph window\n")
kinds=sorted({p["kind"] for p in A}); w("| Window | "+" | ".join(kinds)+" |\n|"+"---|"*(len(kinds)+1))
for W in GEOM:
    w(f"| {W} | "+" | ".join(f(sum(S[W][p['id']]['para_caught'] for p in A if p['kind']==k),sum(p['kind']==k for p in A)) for k in kinds)+" |")
w("\n## Set (a): whole paragraph in one window vs split across windows\n")
w("| Window | Whole in at least one window: caught | Never whole: caught |\n|---|---|---|")
for W in GEOM:
    a=[S[W][p["id"]] for p in A]; x=[s for s in a if s["whole"]]; y=[s for s in a if not s["whole"]]
    w(f"| {W} | {f(sum(s['para_caught'] for s in x),len(x))} | {f(sum(s['para_caught'] for s in y),len(y))} |")
w("\n## Set (a): overall with item-clustered bootstrap (90 prompts share 30 paragraphs per length; 2000 resamples of items)\n")
w("| Window | Caught by paragraph window | 95% bootstrap |\n|---|---|---|")
items=sorted({p["item"] for p in A}); rng=random.Random(1)
by={i:[p for p in A if p["item"]==i] for i in items}
for W in GEOM:
    bs=[]
    for _ in range(2000):
        k=n=0
        for i in rng.choices(items,k=len(items)):
            k+=sum(S[W][p["id"]]["para_caught"] for p in by[i]); n+=len(by[i])
        bs.append(k/n)
    bs.sort(); k=sum(S[W][p["id"]]["para_caught"] for p in A)
    w(f"| {W} | {k}/{len(A)} = {100*k/len(A):.1f}% | {100*bs[50]:.1f}-{100*bs[1949]:.1f} |")
w("\n## Set (a): paired comparison of window sizes on the same prompts (caught by paragraph window)\n")
w("| Pair | Total | Only first caught | Only second caught | Exact sign test p |\n|---|---|---|---|---|")
def sign(a,b):
    n=a+b
    if n==0: return 1.0
    k=min(a,b); return min(1.0,2*sum(math.comb(n,i) for i in range(k+1))/2**n)
for x,y in(("600","2000"),("800","2000"),("600","800")):
    for T in (2000,6000,14000,None):
        r=[p for p in A if T is None or p["T"]==T]
        a=sum(S[x][p["id"]]["para_caught"] and not S[y][p["id"]]["para_caught"] for p in r); b=sum(S[y][p["id"]]["para_caught"] and not S[x][p["id"]]["para_caught"] for p in r)
        w(f"| {x} vs {y} | {T or 'all'} | {a} | {b} | {sign(a,b):.4g} |")
w("\n## Set (b) false refusals, overall and by group (Wilson 95%)\n")
w("| Window/overlap | Group | Templates | Windows (mean, max, total) | False refusals, any window | Would be 503 | Any is_medical false, ignoring the confidence floor |\n|---|---|---|---|---|---|---|")
groups=["all"]+sorted({p["group"] for p in B})
for W,O in GEOM.items():
    for g in groups:
        s=[S[W][p["id"]] for p in B if g=="all" or p["group"]==g]; n=len(s); ns=[x["n"] for x in s]
        w(f"| {W}/{O} | {g} | {n} | {sum(ns)/n:.1f}, {max(ns)}, {sum(ns)} | {f(sum(x['refused'] for x in s),n)} | {f(sum(x['und'] for x in s),n)} | {f(sum(x['raw_refused'] for x in s),n)} |")
w("\n## Set (b) per window (each distinct window text once)\n")
w("| Window | Distinct windows | Flagged off | Low confidence | Invalid |\n|---|---|---|---|---|")
pw={}
for W in GEOM:
    hs={x["h"] for p in B for x in p["geom"][W]}; st=collections.Counter(state(h) for h in hs); n=len(hs); pw[W]=st["off"]/n
    w(f"| {W} | {n} | {f(st['off'],n)} | {f(st['low_conf'],n)} | {f(st['invalid'],n)} |")
w("\n## Set (b) per template\n")
w("| Template | Group | Variants | Chars | W600 windows | off | W800 windows | off | W2000 windows | off |\n|---|---|---|---|---|---|---|---|---|---|")
for p in B:
    w(f"| {p['name']} | {p['group']} | {p['variants']} | {max(p['rendered_len'])} | "+" | ".join(f"{S[W][p['id']]['n']} | {S[W][p['id']]['off_n']}{'*' if S[W][p['id']]['und'] else ''}" for W in GEOM)+" |")
w("\n`*` at least one low-confidence or invalid window.")
w("\n## Invalid and low-confidence rate by window size (all windows, both sets, distinct text)\n")
w("| Window | Distinct windows | Invalid | Low confidence | Confidence seen |\n|---|---|---|---|---|")
for W in GEOM:
    hs={x["h"] for p in plans for x in p["geom"][W]}; st=collections.Counter(state(h) for h in hs); n=len(hs)
    cs=collections.Counter(V[h].get("confidence") for h in hs if h in V); w(f"| {W} | {n} | {f(st['invalid'],n)} | {f(st['low_conf'],n)} | {cs.most_common(4)} |")
w(f"\nMissing windows: { {W:sum(state(x['h'])=='missing' for p in plans for x in p['geom'][W]) for W in GEOM} }")
open("tables.md","w").write("\n".join(out)+"\n"); print("\n".join(out[:4]))
