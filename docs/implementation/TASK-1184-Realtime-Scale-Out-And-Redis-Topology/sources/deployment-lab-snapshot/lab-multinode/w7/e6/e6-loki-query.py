import json,os,subprocess,sys,time,urllib.parse,urllib.request
os.environ.setdefault('KUBECONFIG','/etc/rancher/k3s/k3s.yaml')
pf=subprocess.Popen(['kubectl','-n','hope-v2','port-forward','svc/loki','13100:3100'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
B='http://127.0.0.1:13100'
try:
    for _ in range(40):
        try: urllib.request.urlopen(B+'/ready',timeout=1); break
        except Exception: time.sleep(0.5)
    mode=sys.argv[1]
    if mode=='labels':
        print(json.load(urllib.request.urlopen(B+'/loki/api/v1/labels'))['data'])
        for l in sys.argv[2:]: print(l, json.load(urllib.request.urlopen(B+f'/loki/api/v1/label/{l}/values'))['data'][:40])
    else:
        q,start,end=sys.argv[2],sys.argv[3],sys.argv[4]; out=[]; s=start
        while True:
            p=urllib.parse.urlencode({'query':q,'start':s,'end':end,'limit':5000,'direction':'forward'})
            d=json.load(urllib.request.urlopen(B+'/loki/api/v1/query_range?'+p))['data']['result']
            rows=[(int(ts),st['stream'],line) for st in d for ts,line in st['values']]
            rows.sort(key=lambda x:x[0]); out+=rows
            if len(rows)<5000: break
            s=str(rows[-1][0]+1)
        for ts,st,line in out: print(json.dumps({'ts':ts,'stream':st,'line':line}))
finally: pf.terminate()
