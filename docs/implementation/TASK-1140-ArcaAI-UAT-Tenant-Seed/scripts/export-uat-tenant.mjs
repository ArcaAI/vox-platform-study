// Read-only export of the ArcaAI UAT tenant. GET only. No secrets written: keys are field-filtered below.
import fs from 'node:fs';
const base='/Users/taphuynh/Desktop/igglo/ARCAAI/hope-v2/docs/implementation/TASK-1118-ArcaAI-UAT-Tenant-E2E/scripts/';
const out=new URL('./uat-export/', import.meta.url);
const { call, unwrap } = await import(base+'lib.mjs');
const { taToken } = await import(base+'ta.mjs');
const token = await taToken();
const items=(x)=>Array.isArray(x)?x:(x?.items??x?.data??[]);
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const get=async(p)=>{let r;for(let i=0;i<8;i++){await sleep(350);r=await call('GET',p,{token});if(r.status!==429)break;const w=Number(r.headers['retry-after']||0);const ms=Math.max(w*1000,15000);console.log('429, wait',ms,p);await sleep(ms);} if(r.status>=300) console.log('FAIL',p,r.status); return {status:r.status,body:unwrap(r)};};
const list=async(p)=>items((await get(p)).body);
const save=(n,d)=>fs.writeFileSync(new URL(n,out),JSON.stringify(d,null,1));
const scrub=(o)=>JSON.parse(JSON.stringify(o,(k,v)=>/secret|password|apikey|api_key|token|verifier|hash$/i.test(k)&&typeof v==='string'?'[REDACTED]':v));

save('departments.json',scrub(await list('/admin/departments?limit=100')));
const agents=await list('/admin/agents?limit=200'); const fullAgents=[];
for(const a of agents){fullAgents.push((await get(`/admin/agents/${a.id}`)).body)}
save('agents.json',scrub(fullAgents));
const prompts=await list('/admin/prompt-templates?limit=200'); const fullPrompts=[];
for(const t of prompts){const b=(await get(`/admin/prompt-templates/${t.id}`)).body; const v=await get(`/admin/prompt-templates/${t.id}/versions?limit=50`); fullPrompts.push({...b,_versions:items(v.body)})}
save('prompt-templates.json',scrub(fullPrompts));
const docs=await list('/admin/document-templates?limit=200'); const fullDocs=[];
for(const t of docs){const b=(await get(`/admin/document-templates/${t.id}`)).body; const v=await get(`/admin/document-templates/${t.id}/versions?limit=50`); fullDocs.push({...b,_versions:items(v.body)})}
save('document-templates.json',scrub(fullDocs));
const wf=await list('/admin/workflow-definitions?limit=200'); const fullWf=[];
for(const w of wf){fullWf.push((await get(`/admin/workflow-definitions/${w.id}`)).body)}
save('workflows.json',scrub(fullWf));
save('workflow-lineages.json',scrub(await list('/admin/workflow-definitions/lineages?limit=200')));
save('workflow-assignments.json',scrub(await list('/admin/workflow-assignments?limit=200')));
save('agent-assignments.json',scrub(await list('/admin/agent-assignments?limit=200')));
const schemas=await list('/admin/consultation-context-schemas?limit=50'); const fullS=[];
for(const s of schemas){const b=(await get(`/admin/consultation-context-schemas/${s.id}`)).body; const v=await get(`/admin/consultation-context-schemas/${s.id}/versions?limit=50`); fullS.push({...b,_versions:items(v.body)})}
save('context-schemas.json',scrub(fullS));
save('users.json',scrub(await list('/admin/users?limit=100')));
for(const [n,p] of Object.entries({tenantMe:'/tenants/me',guardrail:'/admin/tenant-guardrail-policies',routing:'/admin/ai-routing-policies',connections:'/admin/ai-provider-connections?limit=50',templateAssign:'/admin/document-template-assignments?limit=200',settings:'/admin/global-settings?limit=200',origins:'/admin/tenant-allowed-origins?limit=50',webhooks:'/admin/webhooks?limit=50'})){
  const r=await get(p); save(`misc-${n}.json`,scrub({status:r.status,body:r.body}));
}
const c=(f)=>{const d=JSON.parse(fs.readFileSync(new URL(f,out)));return Array.isArray(d)?d.length:'obj'};
for(const f of fs.readdirSync(out)) console.log(f,c(f),fs.statSync(new URL(f,out)).size);
