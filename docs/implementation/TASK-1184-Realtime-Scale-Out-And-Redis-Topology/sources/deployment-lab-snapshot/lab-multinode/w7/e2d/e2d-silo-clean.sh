export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
# E-2d standing rule: this run's synthetic recordings. Both prefixes held nothing for 2026/11/26 before E-2d (checked 07:06Z), so
# everything under them now is E-2d's. Prints count and size before deleting.
kubectl -n hope-v2 exec hope-silo-ha-0 -- sh -c 'for p in hope-recordings-arcaai/2026/11/26/ hope-audio/2026/11/26/; do du=$(mc --insecure du n/$p 2>/dev/null | tail -1); mc --insecure rm --recursive --force n/$p >/dev/null 2>&1; echo "$p before: $du; after: $(mc --insecure du n/$p 2>/dev/null | tail -1)"; done'
