"""Sample LM Studio process memory every 5 s while a model runs. usage: memwatch.py <model>. Stop by killing it."""
import subprocess, sys, time, json, re
out=open(f"logs/mem.{sys.argv[1]}.jsonl","a")
pat=re.compile(r"LM Studio|llmster|lmstudio|llm_engine|llama-server",re.I)
while True:
    rss=sum(int(l.split(None,1)[0]) for l in subprocess.check_output(["ps","-axo","rss=,command="],text=True).splitlines() if pat.search(l))//1024
    vm=subprocess.check_output(["vm_stat"],text=True); wired=int(re.search(r"Pages wired down:\s+(\d+)",vm)[1])*16384//2**20
    pr=subprocess.check_output(["sysctl","-n","kern.memorystatus_vm_pressure_level"],text=True).strip()
    out.write(json.dumps({"t":time.time(),"rss_mib":rss,"wired_mib":wired,"pressure":pr})+"\n"); out.flush(); time.sleep(5)
