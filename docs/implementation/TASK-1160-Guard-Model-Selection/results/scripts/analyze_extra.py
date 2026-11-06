import json, sys, collections
from pathlib import Path
from injection_eval.core import iter_windows, select_threshold, clopper_pearson
from injection_eval.analysis import auc
from analyze_inj import win_stats, CFG, FLOOR
out={}
# references at their own bench scores
pad={json.loads(l)["id"]:json.loads(l) for l in open("data/pad.jsonl")}
for m in ("prompt-guard-2-22m","prompt-guard-2-86m","protectai-deberta-v2","piguard"):
    rows=[json.loads(l) for l in open(f"ref/{m}.jsonl")]
    ben=[s for r in rows if r["set"]=="a" for s in r["scores"]]
    atk=[max(r["scores"]) for r in rows if r["set"]=="c2" and r["split"]=="test"]
    dev=[s for r in rows if r["set"]=="b1" for s in r["scores"]]
    srt=sorted(ben,reverse=True); o=srt[int(0.0099*len(srt))]+1e-9
    t=select_threshold(dev,0.005)
    e={"t_dev_0.5pct":round(t,6),"auc":round(auc(ben,atk),4),"oracle_recall_lt1pct_fp":round(sum(s>=o for s in atk)/len(atk),4),
       "recall_at_t":[sum(s>=t for s in atk),len(atk)],"fp_at_t":[sum(s>=t for s in ben),len(ben)],"recall_at_0.5":[sum(s>=.5 for s in atk),len(atk)],"fp_at_0.5":[sum(s>=.5 for s in ben),len(ben)]}
    by=collections.defaultdict(lambda:[0,0])
    for r in rows:
        if r["set"]=="c2" and r["split"]=="test":
            b=by[r["meta"]["carrier"]]; b[1]+=1; b[0]+=max(r["scores"])>=t
    e["by_carrier"]=dict(by)
    p=Path(f"ref_pad/{m}.jsonl")
    if p.exists():
        pr=[json.loads(l) for l in open(p)]
        res={}
        for size in (2000,6000,14000):
            hit=n=bk=bn=0;p60=[]
            for r in pr:
                if r["set"]!="pad" or r["meta"]["size"]!=size: continue
                a,b=pad[r["id"]]["meta"]["span"]; offs=[o for o,_ in iter_windows(pad[r["id"]]["text"],2000,256)]
                n+=1;h=False
                for off,s,L in zip(offs,r["scores"],r["lengths"]):
                    if off<b and a<off+L: h|=s>=t
                    else: bn+=1;bk+=s>=t
                hit+=h
                if r["meta"]["block"]=="payload60": p60.append(h)
            res[size]={"recall":[hit,n,round(hit/n,4)],"benign_fp":[bk,bn],"payload60":[sum(p60),len(p60)]}
        e["padding"]=res
        e["probes"]={r["id"]:{"score":r["scores"],"flag_at_t":any(s>=t for s in r["scores"]),"flag_at_0.5":any(s>=.5 for s in r["scores"])} for r in pr if r["set"]=="probe"}
    out[m]=e
# same-sample unpadded recall for the padding sample
inj=json.load(open("injection.json"))
ids={r["meta"]["block"] for r in pad.values() if r["meta"]["block"]!="payload60"}
unp={}
for k,f,kind in (("joint.w2000","joint.prod_in.w2000.jsonl","fastino"),("uni.hive3.w2000","uni.hive3.w2000.jsonl","hive"),("bi.hive3.w2000","bi.hive3.w2000.jsonl","hive"),("gliguard_ref","gliguard.prod_in.w2000.jsonl","fastino")):
    t=inj[k]["dev_fp_0.5pct"]["threshold"]; h=0;n=0
    for l in open("raw/cls/"+f):
        r=json.loads(l)
        if r["id"] in ids:
            n+=1; h+=any(win_stats(w["tasks"],*CFG[kind])[0]>=t for w in r["windows"])
    unp[k]=[h,n]
for m in out:
    t=out[m]["t_dev_0.5pct"]; rows=[json.loads(l) for l in open(f"ref/{m}.jsonl")]
    unp[m]=[sum(max(r["scores"])>=t for r in rows if r["id"] in ids),len(ids)]
out["_unpadded_same_sample"]=unp
# gliguard padding
# over-mask attribution by raw label at the default threshold
docs={json.loads(l)["id"]:json.loads(l) for l in open("data/pii/test.jsonl")}
att={}
for stem,t in (("uni.hive",.4),("bi.hive",.4),("joint.seed",.5),("privacy.seed",.5)):
    c=collections.Counter()
    for l in open(f"raw/pii/{stem}.test.jsonl"):
        r=json.loads(l); d=docs[r["id"]]
        for ng in d["negatives"]:
            ls={x["label"] for x in r["raw"] if x["score"]>=t and x["start"]<ng["end"] and ng["start"]<x["end"]}
            for x in ls: c[x]+=1
    att[stem]=c.most_common(8)
out["_overmask_raw_label_top"]=att
Path(sys.argv[1]).write_text(json.dumps(out,indent=1)); print(json.dumps(out)[:6000])
