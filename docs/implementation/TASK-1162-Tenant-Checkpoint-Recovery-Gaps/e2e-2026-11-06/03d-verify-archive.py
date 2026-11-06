# Compares the opened archive with the live baseline: every live id must be in the archive.
import csv,gzip,json,os,sys,glob
csv.field_size_limit(10**9)
R='/Users/taphuynh/Desktop/igglo/ARCAAI/hope-v2'
s=json.load(open(R+'/.e2e-tools/.session/ckpt-e2e.json')); o=s['openedDir']
b=json.load(open(R+'/.e2e-tools/ckpt-broker/archive/baseline.json'))
M={'users':'User','departments':'Department','agents':'Agent','promptTemplates':'PromptTemplate','documentTemplates':'DocumentTemplate','workflows':'WorkflowDefinition','workflowAssignments':'WorkflowAssignment','contextSchemas':'ConsultationContextSchema','apiKeys':'ApiKey','serviceAccounts':'ServiceAccount','consultations':'Consultation'}
def rows(n):
    p=f'{o}/db/{n}.csv.gz'
    if not os.path.exists(p): return None
    with gzip.open(p,'rt',newline='') as f: return list(csv.DictReader(f))
out={}
for k,m in M.items():
    r=rows(m); live=set(b[k]['rows'])
    if r is None: out[k]={'model':m,'file':'absent','live':len(live)}; continue
    ids={x.get('id') for x in r}
    out[k]={'model':m,'archived':len(r),'live':len(live),'liveMissingFromArchive':len(live-ids)}
man=json.load(open(o+'/manifest.json'))
tbl=man['tables']; items=tbl.items() if isinstance(tbl,dict) else [(t.get('name') or t.get('model'),t) for t in tbl]
def n(v): return v.get('rows',v.get('rowCount')) if isinstance(v,dict) else v
clin={k:n(v) for k,v in items if k in('Consultation','ConsultationEncounter','ConsultationSession','Transcript','TranscriptSegment','ConsultationReport','ConsultationDocument','WorkflowRun') or 'Transcript' in str(k) or 'Summary' in str(k)}
nz=sum(1 for k,v in items if (n(v) or 0)>0)
sec={}
for m in('User','ApiKey','ServiceAccount'):
    r=rows(m) or []
    sec[m]=[c for c in (r[0].keys() if r else []) if any(w in c.lower() for w in('password','hash','secret','keyvalue'))]
    if r: sec[m+'_populated']={c:sum(1 for x in r if x[c] not in('','\\N')) for c in sec[m]}
res={'lists':out,'tablesWithRows':nz,'tablesTotal':len(list(items)),'clinicalTables':clin,'mediaFiles':len(man['media']) if hasattr(man['media'],'__len__') else man['media'],'notCaptured':man.get('notCaptured'),'secretColumns':sec}
json.dump(res,open('results/03d-archive-contents.json','w'),indent=1)
for k,v in out.items(): print(k,v)
print('tables with rows',nz,'/',len(list(items)));print('clinical',clin);print('media',res['mediaFiles']);print('notCaptured',str(res['notCaptured'])[:300]);print('secrets',json.dumps(sec)[:400])
