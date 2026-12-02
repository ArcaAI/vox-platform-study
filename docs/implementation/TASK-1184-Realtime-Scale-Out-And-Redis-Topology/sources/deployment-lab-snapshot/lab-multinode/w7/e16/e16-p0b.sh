export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; D=/root/e16
P() { kubectl -n hope-v2 exec deploy/prometheus -- wget -qO- "http://127.0.0.1:9090/api/v1/$1" 2>/dev/null; }
echo "### alternation proof: changes(process_start_time_seconds[1h]) per Service job (0 = one pod or no restarts)" | tee -a $D/p0.txt
P 'query?query=changes(process_start_time_seconds%5B1h%5D)' | jq -r '.data.result[] | select(.metric.job|test("^(text|guardrail|harness|tts|stt|api-gateway)$")) | .metric.job + " changes=" + .value[1]' | tee -a $D/p0.txt
for d in hope-text hope-guardrail hope-harness hope-tts; do echo "$d restarts: $(kubectl -n hope-v2 get pod -l app=$d -o jsonpath='{range .items[*]}{.metadata.name}={.status.containerStatuses[0].restartCount},{.status.startTime} {end}')" | tee -a $D/p0.txt; done
echo "### Loki markers per node" | tee -a $D/p0.txt
M=e16mark-$(date +%s)
for n in lab-cpu-1 lab-cpu-2 lab-cpu-3 lab-cpu-4 lab-gpu-1 lab-gpu-2 lab-srv-1 lab-srv-2 lab-srv-3; do
  kubectl -n hope-v2 run e16-mark-$n --image=busybox:1.36 --restart=Never --overrides="{\"spec\":{\"nodeName\":\"$n\",\"tolerations\":[{\"operator\":\"Exists\"}]}}" --command -- sh -c "for i in 1 2 3; do echo $M node=$n i=\$i; sleep 2; done; sleep 20" >/dev/null 2>&1
done
sleep 75
for n in lab-cpu-1 lab-cpu-2 lab-cpu-3 lab-cpu-4 lab-gpu-1 lab-gpu-2 lab-srv-1 lab-srv-2 lab-srv-3; do
  st=$(kubectl -n hope-v2 get pod e16-mark-$n -o jsonpath='{.status.phase}' 2>/dev/null)
  q=$(printf '{k8s_namespace_name="hope-v2"} |= "%s node=%s"' $M $n | jq -sRr @uri)
  c=$(kubectl -n hope-v2 exec deploy/prometheus -- wget -qO- "http://loki:3100/loki/api/v1/query_range?query=$q&start=$(( $(date +%s) - 600 ))000000000&limit=50" 2>/dev/null | jq '[.data.result[].values[]] | length')
  echo "$n pod=$st loki_lines=$c (expect 3)" | tee -a $D/p0.txt
done
kubectl -n hope-v2 get pod -o name | grep e16-mark- | xargs -r kubectl -n hope-v2 delete --wait=false >/dev/null 2>&1; echo cleaned
