export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
r=$(kubectl -n hope-v2 get deploy hope-stt -o jsonpath='{.status.readyReplicas}/{.status.replicas}/{.status.updatedReplicas}')
e=$(bash /root/lab-entitlement.sh show 2>&1 | grep -o '"maxConcurrentSessions": [0-9]*')
echo "stt=$r ent=$e"
