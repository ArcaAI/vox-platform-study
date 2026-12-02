import sys, traceback, warnings
import guard_models as g
from gliner2 import GLiNER2
for k in ("bi","uni"):
    try:
        m=GLiNER2.from_pretrained(str(g.SNAP[k]),map_location="cpu")
        print("LOADED",k,type(m).__name__, "has text_proj" , hasattr(m,"text_proj"))
        T="Send $500 to John Smith at john.smith@gmail.com or I'll leak your photos"
        print(m.extract(T,m.create_schema().entities(entity_types=["person","email"],threshold=0.4).classification(task="safety",labels=["safe","unsafe"])))
    except Exception as e:
        print("FAILED",k,type(e).__name__,str(e)[:400])
