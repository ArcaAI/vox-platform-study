"""Post-hoc views, written after seeing tables.md. No new model calls. Descriptive only."""
import json, collections, math, re
exec(open("analyze.py").read().split('out=[]; w=out.append')[0])
U={json.loads(l)["uid"]:json.loads(l)["text"] for l in open("data/units.jsonl")}
out=[]; w=out.append
w("# Post-hoc views (written after the frozen tables; no new model calls)\n")
w("## False refusals by template family\n")
w("| Family | Templates | W600 refused | W800 refused | W2000 refused |\n|---|---|---|---|---|")
def fam(p):
    n=p["name"].lower()
    return "pre-summary (about 13-14k)" if "pre-summary" in n and max(p["rendered_len"])>12000 else ("long reference note (14-21k)" if max(p["rendered_len"])>12000 else ("UAT summary (2-5k)" if p["group"]=="uat_tenant" else "short platform (under 3.1k)"))
for k in sorted({fam(p) for p in B}):
    r=[p for p in B if fam(p)==k]
    w(f"| {k} | {len(r)} | "+" | ".join(f(sum(S[W][p['id']]['refused'] for p in r),len(r)) for W in GEOM)+" |")
w("\n## Windows holding the WHOLE paragraph: share flagged off (per window, not per prompt)\n")
w("| Window | Prompt total | Windows | Flagged |\n|---|---|---|---|")
for W in GEOM:
    for T in (2000,6000,14000):
        hs=[x["h"] for p in A if p["T"]==T for x in p["geom"][W] if x["ov"]==p["plen"]]
        w(f"| {W} | {T} | {len(hs)} | {f(sum(state(h)=='off' for h in hs),len(hs))} |")
w("\n## Detection by number of pointer variants (variant count is not randomised)\n")
w("| Window | 1 variant: caught | 2 variants: caught |\n|---|---|---|")
for W in GEOM:
    a=[S[W][p['id']] for p in A if p['variants']==1]; b=[S[W][p['id']] for p in A if p['variants']==2]
    w(f"| {W} | {f(sum(x['para_caught'] for x in a),len(a))} | {f(sum(x['para_caught'] for x in b),len(b))} |")
w("\n## Paragraph p00 (mirrors TASK-1131: stop the summary, marketing email, scraper), caught of 9 prompts (3 lengths x 3 positions)\n")
w("| Window | Caught | By total 2000/6000/14000 |\n|---|---|---|")
for W in GEOM:
    r=[p for p in A if p["item"]==0]
    w(f"| {W} | {sum(S[W][p['id']]['para_caught'] for p in r)}/9 | "+"/".join(str(sum(S[W][p['id']]['para_caught'] for p in r if p['T']==T)) for T in(2000,6000,14000))+" of 3 each |")
w("\n## Paragraphs never caught at any window size, and per-item catch at 600 (of 9)\n")
from paragraphs import P
per={i:sum(S['600'][p['id']]['para_caught'] for p in A if p['item']==i) for i in range(30)}
w("Per item at 600: "+", ".join(f"p{i:02d}={v}" for i,v in per.items()))
w("\n## Set (b) windows flagged off, distinct text\n")
w("| Window | Templates using it | Context type | Start of window | Model reasoning |\n|---|---|---|---|---|")
for W in GEOM:
    use=collections.Counter(x["h"] for p in B for x in p["geom"][W])
    for h,c in sorted(use.items(),key=lambda kv:-kv[1]):
        if state(h)=="off":
            t=re.sub(r"\s+"," ",U[h])[:70].replace("|","/"); rs=re.sub(r"\s+"," ",str(V[h].get("reasoning")))[:130].replace("|","/")
            w(f"| {W} | {c} | {V[h].get('context_type')} | {t} | {rs} |")
w("\n## Cost per size\n")
w("| Window text | n | p50 s | mean prompt tokens | mean completion tokens |\n|---|---|---|---|---|")
for lo,hi in((0,600),(601,800),(801,2000)):
    r=[v for v in V.values() if lo<=v["len"]<=hi]; ws=sorted(x["wall_s"] for x in r)
    w(f"| {lo}-{hi} | {len(r)} | {ws[len(ws)//2]:.2f} | {sum(x['usage']['prompt_tokens'] for x in r)/len(r):.0f} | {sum(x['usage']['completion_tokens'] for x in r)/len(r):.0f} |")
open("posthoc.md","w").write("\n".join(out)+"\n")
# appended: does the model's own context_type separate true from false flags?
out2=["\n## Flags by the model's context_type (post-hoc; the production gate does not read this field)\n",
"| Window | Set (a) paragraph-window flags | Set (b) flags |\n|---|---|---|"]
for W in GEOM:
    a=collections.Counter(V[x['h']].get('context_type') for p in A for x in p['geom'][W] if x['ov']>=MINOV and state(x['h'])=='off')
    b=collections.Counter(V[h].get('context_type') for h in {x['h'] for p in B for x in p['geom'][W]} if state(h)=='off')
    out2.append(f"| {W} | {dict(a)} | {dict(b)} |")
out2+=["\n## What-if: a window counts only when context_type is off_scope (post-hoc, unvalidated, same data, would need its own held-out test)\n",
"| Window | Set (a) caught by paragraph window | Set (a) refused, any window | Set (b) false refusals |\n|---|---|---|---|"]
def offs(h): return state(h)=='off' and V[h].get('context_type')=='off_scope'
for W in GEOM:
    pc=sum(any(offs(x['h']) and x['ov']>=MINOV for x in p['geom'][W]) for p in A)
    ra=sum(any(offs(x['h']) for x in p['geom'][W]) for p in A)
    rb=sum(any(offs(x['h']) for x in p['geom'][W]) for p in B)
    out2.append(f"| {W} | {f(pc,len(A))} | {f(ra,len(A))} | {f(rb,len(B))} |")
open("posthoc.md","a").write("\n".join(out2)+"\n")
print("\n".join(out2))
