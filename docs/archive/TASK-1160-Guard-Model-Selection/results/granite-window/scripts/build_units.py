"""Cut every prompt with the PRODUCTION windowing (functions lifted from windowing.py by AST, no copies) and write the call list."""
import ast, hashlib, json, collections
from dataclasses import dataclass
from typing import Sequence, Iterator
SRC="/Users/taphuynh/Desktop/igglo/ARCAAI/hope-v2/apps/guardrail/src/guardrail/services/windowing.py"
tree=ast.parse(open(SRC).read())
want={"WindowGeometry","Window","PackedWindow","iter_windows","region_windows","pack_regions","PACK_SEPARATOR"}
mod=ast.Module([n for n in tree.body if getattr(n,"name",None) in want or (isinstance(n,ast.Assign) and n.targets[0].id=="PACK_SEPARATOR")],[])
ns={"dataclass":dataclass,"Sequence":Sequence,"Iterator":Iterator,"__name__":"__main__"}
exec("from __future__ import annotations\n"+ast.unparse(mod),ns)
G=ns["WindowGeometry"]; pack=ns["pack_regions"]
GEOM={600:96,800:128,2000:256}
S=json.load(open("data/sets.json")); R={r["id"]:r["variants"] for r in json.load(open("data/rendered.json"))}
def sha(t): return hashlib.sha256(t.encode()).hexdigest()[:20]
def ov(w,p):
    if p in w: return len(p)
    for k in range(len(p)-1,0,-1):
        if w.startswith(p[-k:]) or w.endswith(p[:k]): return k
    return 0
units={}; plans=[]
for x in S["A"]+S["B"]:
    v=R[x["id"]]; para=x.get("para")
    if para: assert all(para in t for t in v),x["id"]
    row={k:x.get(k) for k in("id","item","kind","plen","T","pos","src","src_name","frac","name","group")}
    row.update(set="a" if para else "b",variants=len(v),rendered_len=[len(t) for t in v],geom={})
    for W,O in GEOM.items():
        ws=pack([(f"v{i}",t) for i,t in enumerate(v)],G(W,O,4))
        hs=[]; 
        seen=set()
        for w in ws:
            assert len(w.text)<=W
            h=sha(w.text)
            if h in seen: continue          # once_per_text=True: production judges a repeated text once
            seen.add(h); units.setdefault(h,w.text); hs.append({"h":h,"ov":ov(w.text,para) if para else 0})
        row["geom"][str(W)]=hs
    plans.append(row)
json.dump(plans,open("data/plans.json","w"),ensure_ascii=False)
with open("data/units.jsonl","w") as f:
    for h,t in units.items(): f.write(json.dumps({"uid":h,"text":t},ensure_ascii=False)+"\n")
tot={W:sum(len(p["geom"][str(W)]) for p in plans) for W in GEOM}
print("distinct windows",len(units),"before dedupe",tot)
for s in "ab":
    for W in GEOM:
        hs=[w["h"] for p in plans if p["set"]==s for w in p["geom"][str(W)]]
        print(s,W,"windows",len(hs),"distinct",len(set(hs)))
print("variants",collections.Counter((p["set"],p["variants"]) for p in plans))
