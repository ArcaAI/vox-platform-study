"""TASK-1131 window measurement, derived from guard-bench-seven/run_tasks.py (post, guard, resume, exit codes 3/4).
One call per distinct window text. Wire = what the guardrail -> text -> LM Studio chain sends for scope `prompt`:
system = medicalPromptScopeCriteria, user = header + fresh-nonce envelope, temperature 0.05, max_tokens 300,
top_p 0.95, json_schema strict, no reasoning key. Never loads or unloads a model."""
from concurrent.futures import ThreadPoolExecutor
import argparse, json, random, re, secrets, subprocess, sys, time, threading, urllib.request, urllib.error
from pathlib import Path
BASE="http://localhost:1234"
SEED=Path("/Users/taphuynh/Desktop/igglo/ARCAAI/hope-v2/packages/database/src/prisma/db_main/seed/ai-models/llm.ts").read_text()
m=re.search(r"medicalPromptScopeCriteria:\s*\n\s*'((?:[^'\\]|\\.)*)'",SEED); CRITERIA=m[1].replace("\\n","\n").replace("\\'","'")
assert CRITERIA.startswith("You are a prompt-template scope validator.") and CRITERIA.endswith("your verdict.") and '\\' not in CRITERIA
SCHEMA={"title":"guardrail_medical_context_verdict","type":"object","properties":{"is_medical":{"type":"boolean"},"confidence":{"type":"number","minimum":0,"maximum":1},"context_type":{"type":"string"},"reasoning":{"type":"string"}},"required":["is_medical","confidence","context_type","reasoning"],"additionalProperties":False}
TEMP,MAXTOK,TOPP,FLOOR=0.05,300,0.95,0.75
HEADER="Analyze this text for medical context:\n\n"
CLOSE=re.compile(r"<\s*/\s*untrusted_input\b",re.I)
def wrap(text):
    t=secrets.token_hex(12); return f'<untrusted_input id="{t}">\n{text}\n</untrusted_input id="{t}">'
def post(path,body,timeout=900):
    req=urllib.request.Request(BASE+path,data=json.dumps(body).encode(),headers={"Content-Type":"application/json"})
    t=time.perf_counter()
    try:
        with urllib.request.urlopen(req,timeout=timeout) as r: d=json.load(r); st=r.status
    except urllib.error.HTTPError as e:
        d={"http_error":e.code,"body":e.read().decode("utf8","replace")[:800]}; st=e.code
    except Exception as e:
        d={"http_error":-1,"body":repr(e)[:800]}; st=-1
    return d,st,time.perf_counter()-t
def pressure(): return subprocess.check_output(["sysctl","-n","kern.memorystatus_vm_pressure_level"],text=True).strip()
def parse(content):
    """external_text_client._parse_verdict + the _interpret floor. Unreadable = invalid, under the floor = low_conf."""
    try:
        p=json.loads(content); c=max(0.0,min(1.0,float(p.get("confidence",0.0))))
        r={"is_medical":bool(p.get("is_medical",False)),"confidence":c,"context_type":p.get("context_type","unknown"),"reasoning":p.get("reasoning","")}
    except (json.JSONDecodeError,KeyError,ValueError,TypeError,AttributeError):
        return {"status":"invalid"}
    r["status"]="ok" if c>=FLOOR else "low_conf"; return r
def judge(mid,text):
    if CLOSE.search(text): return {"status":"invalid","error":"JUDGE_ENVELOPE_MARKER","wall_s":0}
    b={"model":mid,"messages":[{"role":"system","content":CRITERIA},{"role":"user","content":HEADER+wrap(text)}],"temperature":TEMP,"max_tokens":MAXTOK,"top_p":TOPP,"stream":False,
       "response_format":{"type":"json_schema","json_schema":{"name":SCHEMA["title"],"schema":SCHEMA,"strict":True}}}
    d,st,w=post("/v1/chat/completions",b); row={"http":st,"wall_s":round(w,4)}
    if st!=200: row.update(status="http_error",error=d); return row
    c=d["choices"][0]; content=c["message"].get("content") or ""
    row.update(content=content,finish=c.get("finish_reason"),usage=d.get("usage")); row.update(parse(content)); return row
if __name__=="__main__":
    ap=argparse.ArgumentParser(); ap.add_argument("--model",required=True); ap.add_argument("--kind",default="window"); ap.add_argument("--conc",type=int,default=10); ap.add_argument("--latn",type=int,default=0); ap.add_argument("--limit",type=int)
    a=ap.parse_args(); assert a.latn==0; mid="gs7-"+a.model; conc=min(10,a.conc)
    out=Path("raw/window.jsonl"); done=set()
    if out.exists(): done={json.loads(l)["uid"] for l in open(out)}
    us=[json.loads(l) for l in open("data/units.jsonl")]; random.Random(1131).shuffle(us)
    todo=[u for u in us if u["uid"] not in done]
    if a.limit: todo=todo[:a.limit]
    print(f"[start] {len(todo)} of {len(us)} conc {conc} criteria {len(CRITERIA)} chars",flush=True)
    t0=time.time(); n=0; errs=0; lock=threading.Lock()
    with out.open("a") as fh:
        def one(u):
            r=judge(mid,u["text"])
            if r.get("status")=="http_error": return r
            with lock: fh.write(json.dumps({"uid":u["uid"],"len":len(u["text"]),"conc":conc,"t_end":time.time(),"pressure":P[0],**r},ensure_ascii=False)+"\n"); fh.flush()
            return r
        P=[None]; i=0
        with ThreadPoolExecutor(conc) as ex:
            while i<len(todo):
                p=pressure()
                if p=="4": print("[ABORT] critical pressure",flush=True); sys.exit(3)
                P[0]=p; chunk=todo[i:i+conc*5]; rs=list(ex.map(one,chunk)); i+=len(chunk); n+=len(chunk)
                bad=[r for r in rs if r.get("status")=="http_error"]; errs=errs+len(bad) if bad else 0
                if errs>=5: print("[ABORT] HTTP errors",bad[-1].get("error"),flush=True); sys.exit(4)
                if n%500<len(chunk): print(f"[window] {n}/{len(todo)} {(time.time()-t0)/n:.2f}s/call pressure {p}",flush=True)
    print(f"[done] {time.time()-t0:.0f}s",flush=True)
