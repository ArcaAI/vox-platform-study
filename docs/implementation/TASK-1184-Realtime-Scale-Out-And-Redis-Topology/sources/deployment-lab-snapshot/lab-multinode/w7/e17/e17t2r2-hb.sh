#!/bin/bash
# TASK-1184 E-17 T2-R2 heartbeat sampler (lab-srv-1): ONE exec in the Temporal pod that describes each workflow of <run.jsonl>
# (workflow id = job id) every ~1 s until <timeout_s>, printing "<epoch> <wid> <pending activity fields>" to $2/hb.txt:
# state, attempt, lastHeartbeatTime, lastStartedTime, heartbeatDetails' chunk_offset/stage when present, or the close event.
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; RUN=$1; O=$2; T=${3:-3600}
IDS=$(python3 -c "import json,sys; print(' '.join(json.loads(l)['id'] for l in open('$RUN') if l.strip() and json.loads(l).get('id')))")
kubectl -n hope-v2 exec deploy/hope-temporal -c temporal -- sh -c "end=\$(( \$(date +%s) + $T )); while [ \$(date +%s) -lt \$end ]; do for w in $IDS; do
  j=\$(temporal workflow describe --address hope-temporal:7233 -n default -w \$w -o json 2>&1 | tr -d '\n ')
  f=\$(echo \"\$j\" | grep -oE '\"(state|attempt|lastHeartbeatTime|lastStartedTime|status)\":\"?[^,\"}]*' | tr '\n' ' ')
  c=\$(echo \"\$j\" | grep -oE 'EVENT_TYPE_WORKFLOW_EXECUTION_[A-Z_]*' | head -1)
  echo \"\$(date +%s) \$w \$f \$c\"; done; sleep 1; done" >> $O/hb.txt 2>&1
