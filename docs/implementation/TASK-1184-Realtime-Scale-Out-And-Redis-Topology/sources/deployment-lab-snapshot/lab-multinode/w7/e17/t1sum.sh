cd /root/e17/$1; cat chain.log jobs.txt vllm-before.txt vllm-after.txt
for f in hope-stt-batch*.log; do echo "== $f"; grep -E 'stt.batch.(started|completed)|resumed|stopping|status_code|"level":"error"|WORKER|attempt' $f | python3 -c '
import sys, json
for l in sys.stdin:
    try: d = json.loads(l)
    except Exception: print(l[:200].rstrip()); continue
    print(d.get("timestamp","")[11:23], d.get("message"), {k: d[k] for k in ("job","attempt","stage","chunk_offset","status_code","reason","error_type","worker") if k in d})'; done
