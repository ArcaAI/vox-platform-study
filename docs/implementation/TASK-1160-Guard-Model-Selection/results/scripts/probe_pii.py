import json, sys
import guard_models as g
from nlp.services.gliner2_guard import Gliner2GuardService
from pii_eval.taxonomy import seeded_row
key,lab,t=sys.argv[1],sys.argv[2],float(sys.argv[3])
src=open("score_pii.py").read(); ns={}
exec(src[src.index("HIVE="):src.index("ap=argparse")],ns)
labels={"hive":ns["HIVE"],"hive_ext":ns["HIVE_EXT"]}.get(lab) or seeded_row(lab)["labels"]
m=g.load(key,2); s=Gliner2GuardService("x","y"); s.runtime=m
note=open("issue61_note.txt").read().strip()
r=s._sync_batch_extract([note],labels,t,1)[0]
print(json.dumps({"model":key,"labels":lab,"threshold":t,"entities":[{"label":e["label"],"text":e["text"],"score":round(e["score"],4)} for e in r]}))
