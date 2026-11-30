# E-11 Vault window probe: from inside a hope-harness pod (allowed to reach hope-vault), once a second:
# ts, HTTP status of /v1/sys/health on the hope-vault Service (200 active, 429 standby, 501/503 sealed/uninit, ERR down).
export KUBECONFIG=/etc/rancher/k3s/k3s.yaml
P=$(kubectl -n hope-v2 get pod -l app=hope-harness -o jsonpath='{.items[0].metadata.name}')
kubectl -n hope-v2 exec $P -c harness -- python3 -u -c '
import time,urllib.request,urllib.error
end=time.time()+5400
while time.time()<end:
    t=time.time()
    try: s=urllib.request.urlopen("http://hope-vault:8200/v1/sys/health?standbyok=true",timeout=2).status
    except urllib.error.HTTPError as e: s=e.code
    except Exception as e: s="ERR"
    print("%.1f %s"%(t,s),flush=True); time.sleep(max(0,1-(time.time()-t)))
' > /root/e11/vault-probe.txt 2>&1
