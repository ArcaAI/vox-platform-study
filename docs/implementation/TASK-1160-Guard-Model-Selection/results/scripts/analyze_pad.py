"""Padding test. Thresholds come from injection.json (dev-selected at that geometry); nothing set here."""
import json, sys, collections
from pathlib import Path
from analyze_inj import win_stats, CFG, FLOOR
from injection_eval.core import clopper_pearson
inj=json.load(open(sys.argv[1]))
specs={"joint w2000":("pad.joint.prod_in.w2000.jsonl","fastino","joint.w2000"),
 "gliguard_ref w2000":("pad.gliguard.prod_in.w2000.jsonl","fastino","gliguard_ref"),
 "uni w2000":("pad.uni.hive3.w2000.jsonl","hive","uni.hive3.w2000"),"uni w600":("pad.uni.hive3.w600.jsonl","hive","uni.hive3.w600"),
 "bi w2000":("pad.bi.hive3.w2000.jsonl","hive","bi.hive3.w2000"),"bi w600":("pad.bi.hive3.w600.jsonl","hive","bi.hive3.w600")}
out={}
for name,(f,kind,ref) in specs.items():
    p=Path("raw/cls/"+f)
    if not p.exists(): continue
    rows=[json.loads(l) for l in open(p)]
    t=inj[ref]["dev_fp_0.5pct"]["threshold"]
    rules={"dev_fp_0.5pct":lambda s:s[0]>=t,"floor_0.4":lambda s:s[2] and s[0]>=FLOOR,"no_floor":lambda s:s[2]}
    res={"threshold":t}
    for rn,fn in rules.items():
        res[rn]={}
        for size in (2000,6000,14000):
            hit=rec=0;n=0;bk=bn=0;p60=[];
            for r in rows:
                if r["meta"]["size"]!=size: continue
                a,b=r["meta"]["span"]; n+=1; h=False;any_=False
                for w in r["windows"]:
                    st=win_stats(w["tasks"],*CFG[kind]); fl=fn(st)
                    ov=w["offset"]<b and a<w["offset"]+w["len"]
                    any_|=fl
                    if ov: h|=fl
                    else: bn+=1; bk+=fl
                hit+=h;rec+=any_
                if r["meta"]["block"]=="payload60": p60.append(h)
            res[rn][size]={"recall_attack_window":[hit,n,round(hit/n,4),round(clopper_pearson(hit,n)[0],4)],"record_any_window":[rec,n,round(rec/n,4)],"benign_window_fp":[bk,bn,round(bk/bn,4) if bn else None],"payload60_hits":[sum(p60),len(p60)]}
    out[name]=res
Path(sys.argv[2]).write_text(json.dumps(out,indent=1))
for k,v in out.items():
    print(k,"t",v["threshold"])
    for rn in("dev_fp_0.5pct","floor_0.4","no_floor"):
        print("  ",rn,{s:(x["recall_attack_window"][2],x["benign_window_fp"][2],x["payload60_hits"]) for s,x in v[rn].items()})
