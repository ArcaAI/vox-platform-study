import subprocess, sys, time, json
for m in ["prompt-guard-2-22m","prompt-guard-2-86m","protectai-deberta-v2","piguard"]:
    t=time.time()
    try:
        r=subprocess.run([sys.executable,"run_ref.py","score","--sets","data/sets","--scores","ref","--models",m,"--threads","4"],timeout=1800,capture_output=True,text=True)
        print("[ref]",m,r.returncode,round(time.time()-t),r.stdout[-200:].replace("\n"," "),r.stderr[-300:].replace("\n"," ") if r.returncode else "",flush=True)
    except subprocess.TimeoutExpired:
        print("[ref] SKIPPED over 30 min",m,flush=True)
