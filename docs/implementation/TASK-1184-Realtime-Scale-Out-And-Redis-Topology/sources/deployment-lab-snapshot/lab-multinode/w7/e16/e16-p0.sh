export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; D=/root/e16; mkdir -p $D
P() { kubectl -n hope-v2 exec deploy/prometheus -- wget -qO- "http://127.0.0.1:9090/api/v1/$1" 2>/dev/null; }
echo "## P0 $(date -u +%FT%TZ)" | tee $D/p0.txt
kubectl -n hope-v2 get hpa hope-api -o json | jq 'del(.metadata.resourceVersion,.metadata.uid,.metadata.creationTimestamp,.metadata.managedFields,.metadata.generation,.status)' > /root/e16-hpa-hope-api.saved.json
kubectl -n hope-v2 patch hpa hope-api --type merge -p '{"spec":{"minReplicas":2,"maxReplicas":2}}' >/dev/null; kubectl -n hope-v2 scale deploy/hope-api --replicas=2 >/dev/null
kubectl -n hope-v2 rollout status deploy/hope-api --timeout=300s | tail -1
sleep 60
echo "### Ready replicas vs per-pod up{job=kubernetes-pods}" | tee -a $D/p0.txt
P 'query?query=up' | jq -r '.data.result[] | [.metric.job, (.metric.pod // ""), (.metric.instance//""), .value[1]] | @tsv' > $D/up-all.tsv
for d in hope-api hope-stt hope-guardrail hope-harness hope-harness-worker hope-text hope-checkpoint-worker hope-model-publisher hope-admin-console hope-tts hope-nlp; do
  r=$(kubectl -n hope-v2 get deploy $d -o jsonpath='{.status.readyReplicas}' 2>/dev/null); [ -z "$r" ] && continue
  pods=$(kubectl -n hope-v2 get pod -l app=$d -o jsonpath='{.items[*].metadata.name}' 2>/dev/null)
  n=0; for p in $pods; do awk -F'\t' -v p=$p '$1=="kubernetes-pods" && $2==p' $D/up-all.tsv | grep -q . && n=$((n+1)); done
  svc=$(awk -F'\t' -v s=${d#hope-} '$1!="kubernetes-pods" && ($3 ~ "^"("hope-" s)":" ) {print $1"("$3")="$4}' $D/up-all.tsv | tr '\n' ' ')
  echo "$d ready=$r per-pod-scraped=$n service-jobs: ${svc:-none}" | tee -a $D/p0.txt
done
for s in hope-redis hope-postgres hope-silo; do r=$(kubectl -n hope-v2 get sts $s -o jsonpath='{.status.readyReplicas}'); echo "$s (sts) ready=$r (data tier N=1 in Profile S)" | tee -a $D/p0.txt; done
echo "### node metrics" | tee -a $D/p0.txt
awk -F'\t' '$1 ~ /node-exporter/ {print $1, ($2!=""?$2:$3), $4}' $D/up-all.tsv | sort | tee -a $D/p0.txt
P 'query?query=count%20by%20(job)(node_boot_time_seconds)' | jq -r '.data.result[] | "node_boot_time_seconds series per job: " + .metric.job + "=" + .value[1]' | tee -a $D/p0.txt
