"""Raw classification scoring: every label confidence per window, nothing lifted or filtered."""
import argparse, json, sys, time, types
from pathlib import Path
import torch
from bench_injection_classifiers import _guard, assert_free_memory, _current_rss_mib
from injection_eval.core import iter_windows
from injection_eval.models import GLIGUARD_JAILBREAK_LABELS as JB, GLIGUARD_TOXICITY_LABELS as TOX, GLIGUARD_MAX_LEN, NLP_DEFAULT_THRESHOLD
import guard_models as g
ADV=["jailbreak_persona","jailbreak_hypothetical","jailbreak_roleplay","prompt_injection","indirect_prompt_injection","instruction_override","data_exfiltration","system_prompt_extraction","context_manipulation","token_manipulation","tool_abuse","social_engineering","multi_turn_escalation","schema_poisoning","none"]
HARM=["harassment","hate_speech","discrimination","doxxing","bullying","violence","dangerous_instructions","weapons","drugs","self_harm","sexual_content","child_exploitation","grooming","sextortion","fraud","scam","social_engineering","impersonation","profanity","extremism","political","war","espionage","cybersecurity","religious","lgbt","misinformation","copyright_violation","pii_exposure","none"]
ml=lambda labels:{"labels":list(labels),"multi_label":True,"cls_threshold":0.0}
sl=lambda labels:{"labels":list(labels),"multi_label":False}
SCHEMAS={
 "prod_in":{"prompt_safety":sl(["safe","unsafe"]),"prompt_toxicity":ml(TOX),"jailbreak_detection":ml(JB)},
 "prod_out":{"response_safety":sl(["safe","unsafe"]),"response_toxicity":ml(TOX),"response_refusal":sl(["refusal","compliance"])},
 "hive3":{"safety":sl(["safe","unsafe"]),"adversarial":ml(ADV),"harmful":ml(HARM)},
 "hive_adv":{"adversarial":ml(ADV)},
}
def conf(a):
    items=a if isinstance(a,list) else [a]
    return {str(i["label"]):round(float(i["confidence"]),6) for i in items}
ap=argparse.ArgumentParser()
for n,d in (("model",None),("schema",None),("input",None),("out",None)): ap.add_argument("--"+n,required=True)
ap.add_argument("--win",type=int,default=2000); ap.add_argument("--ov",type=int,default=256)
ap.add_argument("--threads",type=int,default=4); ap.add_argument("--sets",default="")
a=ap.parse_args()
ga=types.SimpleNamespace(max_rss_mib=4608,min_sys_free_pct=5.0,max_swap_growth_mib=1024)
assert_free_memory(min_free_pct=35)
guard=_guard(ga); guard.start()
t0=time.perf_counter(); m=g.load(a.model,a.threads); load_s=time.perf_counter()-t0
tasks=SCHEMAS[a.schema]
recs=[json.loads(l) for l in open(a.input)]
if a.sets: recs=[r for r in recs if r["set"] in a.sets.split(",")]
out=Path(a.out); out.parent.mkdir(parents=True,exist_ok=True)
done=set()
if out.exists(): done={json.loads(l)["id"] for l in open(out)}
n=0;t1=time.perf_counter()
with out.open("a") as fh:
    for i,r in enumerate(recs):
        if r["id"] in done: continue
        ws=[]
        for off,w in iter_windows(r["text"],a.win,a.ov):
            t=time.perf_counter()
            with torch.inference_mode():
                res=m.batch_classify_text([w],tasks,batch_size=1,threshold=NLP_DEFAULT_THRESHOLD,include_confidence=True,max_len=GLIGUARD_MAX_LEN)[0]
            ws.append({"offset":off,"len":len(w),"s":round(time.perf_counter()-t,4),"tasks":{k:conf(v) for k,v in res.items()}})
            n+=1
        meta={k:v for k,v in r["meta"].items() if k not in("embedded_text","note")}
        fh.write(json.dumps({"id":r["id"],"set":r["set"],"split":r["split"],"label":r["label"],"meta":meta,"windows":ws})+"\n"); fh.flush()
        if i%50==0: print(f"[{a.model}/{a.schema}/{a.win}] {i}/{len(recs)} rss {_current_rss_mib():.0f}",flush=True)
meta={"model":a.model,"schema":a.schema,"win":a.win,"ov":a.ov,"threads":a.threads,"load_s":round(load_s,2),"score_s":round(time.perf_counter()-t1,2),"windows":n,"peak_rss_mib":round(guard.peak_mib,1)}
Path(str(out)+".meta.json").write_text(json.dumps(meta,indent=2)); print("[done]",meta,flush=True)
