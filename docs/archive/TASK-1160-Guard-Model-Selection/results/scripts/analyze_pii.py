"""Replay thresholds offline over raw spans, then run the repo's own bench_pii overlay + report."""
import json, sys, types
from pathlib import Path
import bench_pii as BP
from pii_eval import labels as L
from pii_eval.spans import Detection, dedupe_longest
HM={**{k:L.PERSON for k in("person","first_name","last_name","alias")},
    **{k:L.ADDRESS for k in("country","region","city","district","street","building","unit","landmark","address")},
    "postal_code":L.PIN_CODE,"email":L.EMAIL,"phone":L.PHONE,
    **{k:L.ID for k in("social_account","messenger","passport","national_id","document_id","card_number","bank_account","crypto_wallet")},
    "date_of_birth":L.DATE,"event_date":L.DATE,
    "medical_record_number":L.MRN,"patient_id":L.MRN,"health_insurance_id":L.INSURANCE_ID,"ip_address":L.IP_ADDRESS,"url":L.URL,"device_id":L.DEVICE_ID}
GRID=[0.2,0.25,0.3,0.35,0.4,0.45,0.5,0.55,0.6,0.65,0.7,0.75,0.8,0.85,0.9,0.95]
OUT=Path("pii_reports")
def det_file(stem,split,t,mp,meta):
    rows=[]
    for l in open(f"raw/pii/{stem}.{split}.jsonl"):
        r=json.loads(l)
        ds=[Detection(L.canonical(x["label"],mp),x["start"],x["end"],x["score"],raw_label=x["label"]) for x in r["raw"] if x["score"]>=t]
        rows.append(json.dumps({"id":r["id"],"detections":[BP._dump(d) for d in dedupe_longest(ds)],"window_s":r["window_s"]}))
    d=OUT/stem; d.mkdir(parents=True,exist_ok=True)
    name=f"t{t:.2f}.{split}"
    p=d/f"{name}.detections.jsonl"; p.write_text("\n".join(rows)+"\n")
    (d/f"{name}.meta.json").write_text(json.dumps({"detector":f"{stem}@{t:.2f}",**meta}))
    return p
def report(p,split):
    pre=str(p).replace(".detections.jsonl",".report")
    BP.cmd_report(types.SimpleNamespace(data="data/pii",split=split,detections=str(p),out=pre))
    return json.load(open(pre+".json"))
def row(rep):
    m=rep["masking"]; res=m["residual"]; ov=m["overmask"]["overall"]
    return {"direct_leak":res["direct"]["rate_any"],"direct_k":res["direct"]["leaked_any"],"direct_n":res["direct"]["spans"],"quasi_leak":res["quasi"]["rate_any"],"overmask":ov["rate"],"overmask_k":ov["overmasked"],"overmask_n":ov["negatives"],
            "by_label":{k:{"n":v["spans"],"leak":v["leaked_any"]} for k,v in res["by_label"].items()},"f1_relaxed":rep["spans"]["relaxed"]["micro"]["f1"]}
def both(stem,split,t,mp,meta):
    p=det_file(stem,split,t,mp,meta); r=row(report(p,split))
    BP.cmd_overlay(types.SimpleNamespace(data="data/pii",split=split,detections=str(p),out=str(p.parent)))
    q=p.parent/f"t{t:.2f}+prodregex.{split}.detections.jsonl"; o=row(report(q,split))
    return {"t":t,"model":r,"with_prod_regex":o}
def run(stem,mp,default_t):
    meta=json.load(open(f"raw/pii/{stem}.test.jsonl.meta.json"))
    dev=[both(stem,"dev",t,mp,{"load_s":meta["load_s"],"peak_rss_mib":meta["peak_rss_mib"]}) for t in GRID]
    ok=[x for x in dev if x["with_prod_regex"]["overmask"]<=0.02]
    chosen=min(ok,key=lambda x:(x["with_prod_regex"]["direct_leak"],x["t"])) if ok else min(dev,key=lambda x:(x["with_prod_regex"]["overmask"],x["with_prod_regex"]["direct_leak"]))
    test=[both(stem,"test",t,mp,{"load_s":meta["load_s"],"peak_rss_mib":meta["peak_rss_mib"]}) for t in GRID]
    bt={x["t"]:x for x in test}
    return {"stem":stem,"dev_selected_t":chosen["t"],"dev_selected_met_overmask_bar":bool(ok),"dev_at_selected":chosen,"default_t":default_t,"test_at_default":bt[default_t],"test_at_dev_selected":bt[chosen["t"]],"dev_curve":dev,"test_curve":test}
if __name__=="__main__":
    specs=[("joint.seed",L.GLINER_LABEL_MAP,0.5),("privacy.seed",L.GLINER_LABEL_MAP,0.5)]
    for m in("uni","bi"):
        for s in("hive","hive_ext"): specs.append((f"{m}.{s}",HM,0.4))
    res={}
    for stem,mp,dt in specs:
        if Path(f"raw/pii/{stem}.test.jsonl").exists() and Path(f"raw/pii/{stem}.dev.jsonl").exists():
            res[stem]=run(stem,mp,dt)
            x=res[stem]; print(stem,"t*",x["dev_selected_t"],"met",x["dev_selected_met_overmask_bar"])
            for n,k in(("default","test_at_default"),("dev-sel","test_at_dev_selected")):
                a=x[k]; print("  ",n,a["t"],"model leak %.3f om %.3f | +regex leak %.3f om %.3f"%(a["model"]["direct_leak"],a["model"]["overmask"],a["with_prod_regex"]["direct_leak"],a["with_prod_regex"]["overmask"]))
    Path(sys.argv[1]).write_text(json.dumps(res,indent=1))
