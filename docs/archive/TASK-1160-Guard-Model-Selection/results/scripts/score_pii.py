"""Raw PII scoring at a low floor through production's Gliner2GuardService call; thresholds are replayed offline."""
import argparse, json, time, types
from pathlib import Path
from bench_injection_classifiers import _guard, assert_free_memory, _current_rss_mib
from injection_eval.core import iter_windows
from pii_eval.taxonomy import seeded_row
from nlp.services.gliner2_guard import Gliner2GuardService
import guard_models as g
HIVE=["person","first_name","last_name","alias","country","region","city","district","street","building","unit","postal_code","landmark","address","email","phone","social_account","messenger","passport","national_id","document_id","date_of_birth","event_date","card_number","bank_account","crypto_wallet"]
HIVE_EXT=HIVE+["medical_record_number","patient_id","health_insurance_id","ip_address","url","device_id"]
ap=argparse.ArgumentParser()
for n in ("model","labels","data","split","out"): ap.add_argument("--"+n,required=True)
ap.add_argument("--floor",type=float,default=0.2); ap.add_argument("--threads",type=int,default=4)
a=ap.parse_args()
labels={"hive":HIVE,"hive_ext":HIVE_EXT}.get(a.labels) or seeded_row(a.labels)["labels"]
ga=types.SimpleNamespace(max_rss_mib=4608,min_sys_free_pct=5.0,max_swap_growth_mib=1024)
assert_free_memory(min_free_pct=35); guard=_guard(ga); guard.start()
t0=time.perf_counter(); m=g.load(a.model,a.threads); load_s=time.perf_counter()-t0
svc=Gliner2GuardService("x","y"); svc.runtime=m
docs=[json.loads(l) for l in open(f"{a.data}/{a.split}.jsonl")]
out=Path(a.out); out.parent.mkdir(parents=True,exist_ok=True)
done=set()
if out.exists(): done={json.loads(l)["id"] for l in open(out)}
t1=time.perf_counter()
with out.open("a") as fh:
    for i,d in enumerate(docs):
        if d["id"] in done: continue
        dets=[];ts=[]
        for off,w in iter_windows(d["text"],2000,256):
            t=time.perf_counter(); res=svc._sync_batch_extract([w],labels,a.floor,1)[0]; ts.append(round(time.perf_counter()-t,4))
            dets+= [{"label":e["label"],"start":e["start"]+off,"end":e["end"]+off,"score":e["score"]} for e in res]
        fh.write(json.dumps({"id":d["id"],"raw":dets,"window_s":ts})+"\n"); fh.flush()
        if i%20==0: print(f"[{a.model}/{a.labels}/{a.split}] {i}/{len(docs)} rss {_current_rss_mib():.0f}",flush=True)
Path(str(out)+".meta.json").write_text(json.dumps({"model":a.model,"labels":a.labels,"n_labels":len(labels),"label_list":labels,"split":a.split,"floor":a.floor,"threads":a.threads,"load_s":round(load_s,2),"score_s":round(time.perf_counter()-t1,2),"peak_rss_mib":round(guard.peak_mib,1)},indent=2)); print("[done]",flush=True)
