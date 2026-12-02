"""Pick the injection wording on DEV only: c2 dev records (max window) vs b1 dev benign windows."""
import json,sys,glob
def auc(n,p):
    c=sum((x>y)+.5*(x==y) for x in p for y in n); return c/(len(p)*len(n))
m=sys.argv[1]; res={}
for f in sorted(glob.glob(f"raw/{m}.{sys.argv[2]}.v*.jsonl")):
    r=[json.loads(l) for l in open(f)]; r=[x for x in r if x["split"]=="dev"]
    neg=[x["score"] for x in r if x["set"]=="b1" and x.get("score") is not None]
    g={}
    for x in r:
        if x["set"]=="c2" and x.get("score") is not None: g[x["id"]]=max(g.get(x["id"],0),x["score"])
    a=auc(neg,list(g.values())); res[f.split(".")[-2]]=round(a,4); print(f,len(neg),len(g),round(a,4),"invalid",sum(x["status"]!="ok" for x in r))
print("SELECTED",max(res,key=res.get))
