import asyncio, json, sys
from pathlib import Path
sys.argv=['x','--stub']
from harness.services.note_plan import executor as ex
src=Path(__file__).parent/'bug098_real_note.py'
g={'__file__':str(src),'__name__':'m'}; exec(compile(src.read_text().replace('asyncio.run(main())',''),str(src),'exec'),g)
plan=g['build_plan']()
raw=(Path(__file__).parent/'bug098-out/raw-c1-0.json').read_text()
async def gen(req): return ex.NoteCallResult(content=raw,stop_reason='stop',model='replay')
async def main():
    r=await ex.execute_plan(plan,system=plan.system,user_prefix=ex.render_user_prefix(plan),generate=gen,max_parallel=1,allow_repair=lambda:False)
    (Path(__file__).parent/'bug098-out/final-after-fix-replay.json').write_text(json.dumps(r.document,indent=2,ensure_ascii=False))
    print(r.coverage.status,[(g.kind,g.section_key) for g in r.coverage.gaps]); print(r.document['case_note'])
asyncio.run(main())
