"""Replay the saved model answer (no model call) and name the first function producing each artefact."""
import asyncio, functools, inspect, json, runpy, sys, types
from pathlib import Path
sys.argv=['x','--stub']
from harness.services.note_plan import executor as ex, postpass as pp
src=Path(__file__).parent/'bug098_real_note.py'
code=src.read_text().replace('asyncio.run(main())','')
g={'__file__':str(src),'__name__':'m'}; exec(compile(code,str(src),'exec'),g)
plan=g['build_plan']()
raw=(Path(__file__).parent/'bug098-out/raw-c1-0.json').read_text()
MARKS={'moved2':'Medications:.','num_cite':'2 [S78 E3]','dr_cut':'by Dr [S78','recent_vitals':'Recent Vitals: [S78'}
seen={}
def wrap(mod,name,fn):
    @functools.wraps(fn)
    def w(*a,**k):
        r=fn(*a,**k); s=repr(r)
        inp=repr(a)+repr(k)
        for m,t in MARKS.items():
            if m not in seen and t in s and t not in inp:
                seen[m]=name; import traceback; print(f'{m}: first by {mod}.{name} <-', ' < '.join(f.name+':'+str(f.lineno) for f in reversed(traceback.extract_stack()[-7:-1]) if f.name!='w'),flush=True)
        return r
    return w
import pkgutil,importlib,harness.services.note_plan as P
mods=[importlib.import_module('harness.services.note_plan.'+m.name) for m in pkgutil.iter_modules(P.__path__)]
for mod in mods:
    for n,f in list(vars(mod).items()):
        if inspect.isfunction(f) and n not in ('execute_plan','_run','wrap') and not inspect.iscoroutinefunction(f):
            if f.__module__.startswith('harness'): setattr(mod,n,wrap(mod.__name__.split('.')[-1],n,f))
async def gen(req): return ex.NoteCallResult(content=raw,stop_reason='stop',model='replay')
async def main():
    r=await ex.execute_plan(plan,system=plan.system,user_prefix=ex.render_user_prefix(plan),generate=gen,max_parallel=1,allow_repair=lambda:False)
    print('gaps',[(g.kind,g.section_key,g.detail[:110]) for g in r.coverage.gaps]); print('replay identical to run:', r.document==json.load(open(Path(__file__).parent/'bug098-out/final.json')))
asyncio.run(main())
