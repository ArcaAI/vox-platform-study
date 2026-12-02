#!/bin/bash
# Usage on pve-node1: echo "<script>" | /root/gx.sh <vmid> [timeout]. The script travels base64-encoded,
# which sidesteps the guest-exec quoting trap (memory post-reboot-health-check-recipe).
# on pve-node1: gx <vmid> <timeout> ; reads a bash script on stdin, runs it in the guest via the agent, prints stdout/stderr + exit
id=$1; to=${2:-120}
b64=$(base64 -w0)
out=$(qm guest exec "$id" --timeout "$to" -- bash -c "echo $b64 | base64 -d | bash" 2>&1)
python3 -c 'import json,sys
s=sys.stdin.read()
try:
  d=json.loads(s)
except Exception:
  print(s); sys.exit(1)
sys.stdout.write(d.get("out-data","")); sys.stderr.write(d.get("err-data",""))
print("[exit %s]"%d.get("exitcode"), file=sys.stderr)' <<<"$out"
