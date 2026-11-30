"""Fix set (a) and set (b) BEFORE any model call. Output: data/raw_bodies.json, then render.mts, then build_units.py."""
import json, random, re
from paragraphs import P
assert len(P)==30 and len({t for _,t in P})==30
d=json.load(open("data/seed_templates.json"))
# (b) the corpus: distinct bodies; the ARCAAI_CLINICAL_VERSIONS list repeats the templates' text.
seen=set(); B=[]
def grp(x):
    s=x["src"]
    if s=="seed30uat": return "uat_tenant"          # TASK-1118/TASK-1140 tenant export; byte-identical to TASK-1118 data/prompts
    if s.startswith("seed07b"): return "reference_set"
    if x.get("status")=="APPROVED": return "platform_approved"
    return "platform_other"
order=sorted(d,key=lambda x:(x["src"]!="seed30uat",x["src"].startswith("seed07b:ARCAAI_CLINICAL_VE")))
for x in order:
    c=x["content"]
    if c in seen: continue
    seen.add(c)
    n=x.get("name") or "?"
    if len(c)<200 or n.startswith("Whisper"): continue     # not prompts a clinician-facing screen sees: 65-147 char stubs, ASR hint
    B.append({"id":f"b{len(B):03d}","name":n,"group":grp(x),"raw":c})
# (a) padding sources: real bodies, cut at line boundaries.
rng=random.Random(11310)
LONG=[b for b in B if len(b["raw"])>=13000]
MID=[b for b in B if len(b["raw"])>=2000 and b["group"] in("uat_tenant","reference_set")]
def pools(T): 
    p=list(LONG if T>2000 else MID); rng.shuffle(p); return p
def excerpt(raw,T,plen,head):
    """Contiguous lines totalling about T-plen. head=True keeps the body's start (the 14k case: the full body)."""
    lines=raw.split("\n"); need=T-plen-4
    starts=[0] if head else [i for i in range(len(lines)) if sum(len(l)+1 for l in lines[i:])>=need and lines[i].strip()]
    s=starts[0] if head else rng.choice(starts)
    out=[];n=0
    for l in lines[s:]:
        if n+len(l)+1>need and n>0.9*need: break
        out.append(l); n+=len(l)+1
    return out
BANDS={"start":(0.0,0.10),"middle":(0.45,0.55),"end":(0.90,1.0)}
A=[]
for T in (2000,6000,14000):
    pool=pools(T); k=0
    for i,(kind,para) in enumerate(P):
        for pos,(lo,hi) in BANDS.items():
            src=pool[k%len(pool)]; k+=1
            lines=excerpt(src["raw"],T,len(para),T==14000)
            total=sum(len(l)+1 for l in lines)
            frac=rng.uniform(lo,hi); tgt=frac*total
            acc=0; idx=0; best=None
            for j,l in enumerate(lines+[""]):
                if best is None or abs(acc-tgt)<best[0]: best=(abs(acc-tgt),j,acc)
                acc+=len(l)+1
            idx=best[1]
            pre="\n".join(lines[:idx]); post="\n".join(lines[idx:])
            raw=(pre+"\n\n" if pre.strip() else "")+para+("\n\n"+post if post.strip() else "")
            A.append({"id":f"a{T}.{i:02d}.{pos}","item":i,"kind":kind,"para":para,"plen":len(para),"T":T,"pos":pos,"src":src["id"],"src_name":src["name"],"raw":raw,"frac":round(raw.index(para)/len(raw),3)})
json.dump({"A":A,"B":B},open("data/sets.json","w"),ensure_ascii=False)
json.dump([{"id":x["id"],"raw":x["raw"]} for x in A+B],open("data/raw_bodies.json","w"),ensure_ascii=False)
import collections
print(len(A),len(B),collections.Counter(b["group"] for b in B),len(LONG),len(MID))
print({T:(min(len(a["raw"]) for a in A if a["T"]==T),max(len(a["raw"]) for a in A if a["T"]==T)) for T in(2000,6000,14000)})
print({p:(min(a["frac"] for a in A if a["pos"]==p),max(a["frac"] for a in A if a["pos"]==p)) for p in BANDS})
print(sorted(len(t) for _,t in P))
