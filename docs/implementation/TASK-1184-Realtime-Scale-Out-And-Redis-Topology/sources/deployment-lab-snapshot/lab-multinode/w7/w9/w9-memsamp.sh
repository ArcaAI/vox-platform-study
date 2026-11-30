#!/bin/bash
# TASK-1184 W9 (2026-11-25): STT retained-memory sampler (lab-srv-1). Every 30 s per hope-stt pod: cgroup memory.current, memory.stat
# (anon, file, active/inactive anon/file, kernel, slab), PID 1 (uvicorn) VmRSS/RssAnon/RssFile/VmHWM/Threads, restartCount + pod uid.
# One TSV line per pod per sample. usage: w9-memsamp.sh <out.tsv> <seconds>
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml; OUT=$1; end=$(( $(date +%s) + $2 ))
echo -e "ts\tpod\tnode\trestarts\tuid\tcurrent\tanon\tfile\tactive_anon\tinactive_anon\tactive_file\tinactive_file\tkernel\tslab\tVmRSS_kB\tRssAnon_kB\tRssFile_kB\tVmHWM_kB\tThreads" > $OUT
while [ $(date +%s) -lt $end ]; do
  t=$(date +%s)
  kubectl -n hope-v2 get pod -l app=hope-stt -o jsonpath='{range .items[*]}{.metadata.name} {.spec.nodeName} {.status.containerStatuses[?(@.name=="stt")].restartCount} {.metadata.uid}{"\n"}{end}' | while read p n r u; do
    v=$(kubectl -n hope-v2 exec $p -c stt -- sh -c 'c=$(cat /sys/fs/cgroup/memory.current); s=/sys/fs/cgroup/memory.stat; g(){ awk -v k=$1 "\$1==k{print \$2}" $s; }; printf "%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s" $c $(g anon) $(g file) $(g active_anon) $(g inactive_anon) $(g active_file) $(g inactive_file) $(g kernel) $(g slab); for k in VmRSS RssAnon RssFile VmHWM Threads; do printf "\t%s" $(awk -v k=$k: "\$1==k{print \$2}" /proc/1/status); done' 2>/dev/null)
    echo -e "$t\t$p\t$n\t$r\t${u:0:8}\t$v" >> $OUT
  done
  sleep $(( 30 - ( $(date +%s) - t ) > 0 ? 30 - ( $(date +%s) - t ) : 1 ))
done
