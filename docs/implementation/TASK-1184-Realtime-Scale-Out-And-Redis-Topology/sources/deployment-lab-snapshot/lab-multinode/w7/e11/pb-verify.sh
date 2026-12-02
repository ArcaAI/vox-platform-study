#!/bin/bash
# E-11 playback pass check (orchestrator): every presigned part fetched by consult-playback.mjs must have the SAME size as
# its object on silo-ha. Only the parts recorded by THIS run's session are judged (open is get-or-create, so a
# reused consultation lists earlier encounters' parts too; they are reported, not counted).
# its object on silo-ha (mc stat through hope-minio, TLS verified) and a decoded audio header (RIFF/WAVE or OggS).
# usage (pve-node1): pb-verify.sh <playback.json on lab-load>   prints PB-PASS / PB-FAIL
set -uo pipefail; J=$1
echo "cat $J" | /root/gx.sh 630 30 | grep -v '^\[exit' > /tmp/pb.json
python3 - /tmp/pb.json > /tmp/pb.parts <<'PY'
import json,sys
d=json.load(open(sys.argv[1])); print("consultation",d.get("consultationId"),"session",d.get("sessionId"),"exit",d.get("exit"),file=sys.stderr)
sid=d.get("sessionId") or "-"
mine=[p for p in d.get("playback",[]) if sid in (p.get("objectPath") or "")]
other=[p for p in d.get("playback",[]) if p not in mine]
print("parts of this session:",len(mine),"| earlier parts of the same consultation (not judged):",len(other),[(p.get("http"),(p.get("objectPath") or "")[-40:]) for p in other],file=sys.stderr)
for p in mine: print(p.get("objectPath","-"), p.get("bytes",-1), p.get("audioMagic","-"), p.get("audioOk"), p.get("http"), p.get("urlHost"))
PY
[ -s /tmp/pb.parts ] || { echo "PB-FAIL: no parts"; exit 1; }
fail=0
while read path bytes magic ok http host; do
  obj=${path#/}
  st=$(echo "export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; kubectl -n hope-v2 exec hope-silo-ha-0 -- sh -c 'export SSL_CERT_FILE=/certs/CAs/ca.crt; mc alias set m https://hope-minio:9000 \"\$MINIO_ROOT_USER\" \"\$MINIO_ROOT_PASSWORD\" >/dev/null; mc stat --json m/$obj'" | /root/gx.sh 610 40 | grep -v '^\[exit' | python3 -c 'import json,sys; t=sys.stdin.read(); d=json.loads(t[t.find("{"):t.rfind("}")+1]); print(d.get("size",-1), d.get("type","-"))' 2>/dev/null)
  size=${st%% *}
  r=PASS; { [ "$http" = 200 ] && [ "$ok" = True ] && [ "$size" = "$bytes" ]; } || { r=FAIL; fail=1; }
  echo "part $obj via $host: http=$http fetched=$bytes stored=$size header=$magic -> $r"
done < /tmp/pb.parts
rm -f /tmp/pb.json /tmp/pb.parts
[ $fail = 0 ] && echo PB-PASS || echo PB-FAIL
