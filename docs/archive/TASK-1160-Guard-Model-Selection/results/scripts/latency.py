"""Fresh process per model: load time, peak RSS, single-window p50/p95 at 2 threads on CPU."""
import argparse, json, resource, statistics, sys, time, types
from pathlib import Path
base=resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
import torch, psutil
from injection_eval.core import iter_windows
from injection_eval.models import GLIGUARD_MAX_LEN, NLP_DEFAULT_THRESHOLD
from pii_eval.taxonomy import seeded_row
ap=argparse.ArgumentParser()
for n in ("model","schema","pii_labels","out"): ap.add_argument("--"+n,required=True)
ap.add_argument("--threads",type=int,default=2); ap.add_argument("--n",type=int,default=100)
a=ap.parse_args()
sys.argv=[sys.argv[0]]
import importlib.util
src=open("score_cls.py").read().split("def conf(a)")[0]
ns={}; exec(src,ns); SCHEMAS=ns["SCHEMAS"]; g=ns["g"]
HIVE=open("score_pii.py").read().split('HIVE=',1)[1].split('\n')[0]; HIVE=eval(HIVE)
wins=[w for l in open("data/sets/a.jsonl") for _,w in iter_windows(json.loads(l)["text"],2000,256) if len(w)==2000][:a.n+5]
rss=lambda:psutil.Process().memory_info().rss/2**20
r0=rss(); t=time.perf_counter(); m=g.load(a.model,a.threads); load_s=time.perf_counter()-t; r1=rss()
labels=HIVE if a.pii_labels=="hive" else seeded_row(a.pii_labels)["labels"]
tasks=SCHEMAS[a.schema]
def cls(w):
    with torch.inference_mode(): m.batch_classify_text([w],tasks,batch_size=1,threshold=NLP_DEFAULT_THRESHOLD,include_confidence=True,max_len=GLIGUARD_MAX_LEN)
def ner(w):
    with torch.inference_mode(): m.batch_extract_entities([w],labels,batch_size=1,threshold=0.5,include_confidence=True,include_spans=True,max_len=GLIGUARD_MAX_LEN)
out={"model":a.model,"threads":a.threads,"torch_threads":torch.get_num_threads(),"n_windows":len(wins)-5,"window_chars":2000,"load_s":round(load_s,2),"rss_before_load_mib":round(r0),"rss_after_load_mib":round(r1)}
for name,fn in (("classify",cls),("pii",ner)):
    for w in wins[:5]: fn(w)
    l=[]
    for w in wins[5:]:
        t=time.perf_counter(); fn(w); l.append((time.perf_counter()-t)*1000)
    l.sort(); out[name]={"p50_ms":round(statistics.median(l),1),"p95_ms":round(l[int(.95*(len(l)-1))],1),"max_ms":round(l[-1],1)}
out["rss_end_mib"]=round(rss()); out["peak_rss_mib"]=round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss/2**20)
Path(a.out).write_text(json.dumps(out,indent=2)); print(json.dumps(out))
