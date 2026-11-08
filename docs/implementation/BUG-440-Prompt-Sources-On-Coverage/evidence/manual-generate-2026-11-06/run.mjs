// ALaaS#440 QA flow: 3 same-day visits, Stop, close at once (no review wait), reopen, next visit.
import fs from 'node:fs'; import path from 'node:path';
const A='/Users/taphuynh/Desktop/igglo/ARCAAI/ALaaSv3.0/apps';
const R='/Users/taphuynh/Desktop/igglo/ARCAAI/hope-v2/docs/implementation/TASK-1118-ArcaAI-UAT-Tenant-E2E';
const { chromium } = await import(A+'/web_ui/node_modules/playwright/index.mjs');
const { readWavFile, wrapPcm16AsWav, encodeMmrChunk, sliceIntoFrames, TARGET_SAMPLE_RATE:SR, TARGET_FRAME_MS:FM } = await import(A+'/audio-stream-svc/test/e2e/lib/mmr.mjs');
const out=path.resolve(process.argv[2]??'out'), SECS=+(process.argv[3]??20), code='GEN'; fs.mkdirSync(out,{recursive:true});
const d=JSON.parse(fs.readFileSync(`${R}/testdata/${code}.json`,'utf8'));
const reg=`A440${Date.now().toString().slice(-7)}`, run=`a440ns-${Date.now()}`, wavs=['rv-e1','rv-e2','nv-e1'];
let HIST=[{encounterId:'7000001',date:'2026-08-01T09:00:00',departmentId:'GEN',departmentName:'General Medicine',doctorId:'9001',doctorName:'Dr Synthetic',CaseNotes:[{head:'CASE SHEET',text:'Synthetic earlier visit: hypertension review, amlodipine 5 mg daily, BP 150/90.'}]}];
let regNow=reg;
const log=(...a)=>console.log(new Date().toISOString().slice(11,19),...a);
const b=await chromium.launch({headless:true}); const results=[];
let s_jobs=[];
async function open(label,eventId,n){
  const ctx=await b.newContext({viewport:{width:1280,height:900}}), page=await ctx.newPage();
  const frames=[],cons=[],state={socket:null};
  page.on('console',m=>cons.push(m.text().slice(0,800))); page.on('pageerror',e=>cons.push('PAGEERROR '+e.message.slice(0,300)));
  page.on('websocket',ws=>{ if(!ws.url().includes('/ws/consultation'))return; ws.on('framereceived',({payload})=>{ if(typeof payload==='string'){try{frames.push(JSON.parse(payload))}catch{}}}); });
  const enc={patient:{regNo:regNow,name:d.patient.patient_name,dob:d.patient.dob,gender:d.patient.gender},consultant:{consultantId:`UAT-DR-${code}`,name:`Dr ${d.department_name} UAT`,departmentId:code,departmentName:d.department_name},isNewVisit:n===1,firstVisitInfo:{},vitals:[],encounters:HIST};
  await page.routeWebSocket('**/__audioagent/**',s=>{state.socket=s});
  await page.route('**/__emr/**',x=>x.fulfill({status:200,contentType:'application/json',body:JSON.stringify({status:'Success',message:'',data:enc})}));
  await page.route('**/__audioagent/**',x=>{const p=new URL(x.request().url()).pathname;let body={success:true};if(p.endsWith('/token'))body={access_token:'stub'};else if(p.endsWith('/list_mics'))body={mics:[{id:1,name:'Desk mic'}]};else if(p.endsWith('/dspsettings.json'))body={'Desk mic':{selectedRole:'Doctor'}};return x.fulfill({status:200,contentType:'application/json',body:JSON.stringify(body)})});
  await page.route('**/api/v1/patient/context/**',x=>x.fulfill({status:200,contentType:'application/json',body:JSON.stringify({success:true,encountersWithCaseNotes:HIST,recentVitals:[]})}));
  s_jobs=[]; page.on('request',q=>{if(q.url().includes('pre-summary-job')&&q.method()==='POST')s_jobs.push(q.url().split('/').pop())});
  await page.goto(`http://localhost:5173/?openTab=recording&patientId=${regNow}&sessionId=${eventId}-s&eventId=${eventId}&role=admin`);
  return {ctx,page,frames,cons,state,label,jobs:s_jobs};
}
async function snap(s,step){
  const {page,frames}=s; await page.screenshot({path:`${out}/${s.label}-${step}.png`});
  const body=await page.locator('body').innerText().catch(()=>'' );
  const st=[...frames].reverse().find(f=>f.event==='consultation.state');
  const r={step:`${s.label}/${step}`,phase:await page.locator('.alaas-shell').first().getAttribute('data-phase').catch(()=>null),
    state:st&&{launchState:st.launchState,status:st.status,seq:st.encounter?.seq,count:st.encounterCount,readOnly:st.readOnly},
    earlierPane:await page.locator('[data-slot="earlier-visit"]').evaluateAll(n=>n.map(x=>({v:x.getAttribute('data-visit'),lines:x.querySelectorAll('div > div').length,text:x.innerText.slice(0,70)}))),
    currentHeading:await page.locator('[data-slot="current-visit"]').first().innerText({timeout:500}).catch(()=>null),
    encounterTranscriptFrames:frames.filter(f=>f.event==='encounter.transcript').map(f=>({seq:f.encounterSeq,segs:f.segments?.length})),
    recapFrames:frames.filter(f=>f.event==='encounter.recap').map(f=>f.encounterSeq),
    recapText:/Return Visit|Recap · Encounter|Earlier visit today/i.test(body), generateTile:(body.match(/.{0,40}(Generate case note|Generate note|Generate summary).{0,40}/i)||[null])[0],
    noteEvents:frames.filter(f=>/^note\./.test(f.event)).reduce((a,f)=>(a[f.event]=(a[f.event]||0)+1,a),{}), errors:frames.filter(f=>f.event==='error').map(f=>f.code||f.message), pageErrors:s.cons.filter(c=>c.startsWith('PAGEERROR'))};
  results.push(r); fs.writeFileSync(`${out}/report.json`,JSON.stringify(results,null,1)); fs.writeFileSync(`${out}/${s.label}-${step}.body.txt`,body); log(JSON.stringify(r)); return r;
}
async function record(s,n){
  const {page,state}=s; const start=page.getByRole('button',{name:'Start consultation'});
  await start.waitFor({timeout:90000}); await page.waitForTimeout(3000); await snap(s,'1-ready');
  await start.click(); await page.locator('.alaas-shell[data-phase="recording"]').waitFor({timeout:90000});
  for(let i=0;i<100&&!state.socket;i++)await page.waitForTimeout(100);
  const wav=readWavFile(fs.readFileSync(`${R}/testdata/audio/${code}-${wavs[n-1]}.wav`));
  const plan=sliceIntoFrames(wav.data,SR,FM).slice(0,Math.round(SECS*1000/FM)),t0=Date.now();
  for(let i=0;i<plan.length;i++){state.socket?.send(encodeMmrChunk({micId:1,sampleRate:SR,chunkId:i,name:'Desk mic',wav:wrapPcm16AsWav(plan[i].pcm,SR,1)}));const w=t0+(i+1)*FM-Date.now();if(w>0)await new Promise(z=>setTimeout(z,w));}
  await page.waitForTimeout(4000); await snap(s,'2-recording');
  await page.getByRole('button',{name:'Stop',exact:true}).first().click();
}

const phase=p=>p.locator('.alaas-shell').first().getAttribute('data-phase').catch(()=>null);
const states=f=>f.filter(x=>x.event==='consultation.state').map(x=>`${x.status}/${x.processing}/${x.processingReason??''}/${x.summaryTrigger}/seq${x.encounter?.seq}`);
const gen=p=>p.locator('button',{hasText:/generate/i}).filter({hasNotText:/pre-summary/i});
const notes=s=>s.frames.filter(f=>/^note\.(requested|final|context)/.test(f.event)).map(f=>f.event);
const shot=async(s,name)=>{await s.page.locator('[data-slot="earlier-visit"]').first().scrollIntoViewIfNeeded({timeout:1500}).catch(()=>{}); await s.page.waitForTimeout(300); await s.page.screenshot({path:`${out}/${name}.png`});};
const saveFrames=s=>fs.writeFileSync(`${out}/${s.label}.events.json`,JSON.stringify(s.frames.filter(f=>/^(consultation\.state|note\.|encounter\.recap|encounter\.transcript|transcript\.final)/.test(f.event)).map(f=>({event:f.event,status:f.status,processing:f.processing,processingReason:f.processingReason,summaryTrigger:f.summaryTrigger,encounterSeq:f.encounterSeq??f.encounter?.seq,reason:f.reason,segments:f.segments?.length,basis:f.basis,prompt:f.prompt})),null,1));
const see=async(s,tag)=>log(tag,JSON.stringify({phase:await phase(s.page),state:states(s.frames).at(-1),gen:await gen(s.page).count(),start:await s.page.getByRole('button',{name:'Start consultation'}).count(),visits:await s.page.locator('[data-slot="earlier-visit"]').evaluateAll(n=>n.map(x=>x.getAttribute('data-visit'))),recaps:await s.page.locator('[data-slot="earlier-visit-recap"]').count(),recapFrames:s.frames.filter(f=>f.event==='encounter.recap').map(f=>[f.encounterSeq,(f.sections||[]).length,(f.lines||[]).length]),draft:/Live draft|Drafting/i.test(await s.page.locator('body').innerText()),notes:notes(s),jobs:s.jobs,announce:await s.page.locator('[data-slot="phase-announcement"]').innerText().catch(()=>null)}));
for(let n=1;n<=3;n++){
  const ev=`${run}-e${n}`; const s=await open(`e${n}`,ev,n); if(n===1){await s.page.getByRole('button',{name:'Start consultation'}).waitFor({timeout:90000}); await s.page.waitForTimeout(25000); await see(s,'V1 ready, before Start'); const body=await s.page.locator('body').innerText(); log('presummary area',body.split('AUDIO CHECK')[0].replace(/\n+/g,' | ').slice(0,420)); await s.page.screenshot({path:`${out}/00-visit1-presummary.png`});} await record(s,n); await s.page.waitForTimeout(n===3?15000:25000); await see(s,`V${n} after stop`); await shot(s,`0${n}-visit${n}-stopped-generate`); saveFrames(s);
  if(n<3){await s.ctx.close(); const r=await open(`e${n}r`,ev,n); await r.page.waitForTimeout(10000); await see(r,`V${n} reopened`); await shot(r,`0${n}-visit${n}-reopened`); saveFrames(r); await r.ctx.close(); continue;}
   await gen(s.page).first().click(); const t=Date.now(); while(Date.now()-t<240000&&!s.frames.some(f=>f.event==='note.context'))await s.page.waitForTimeout(1000); await s.page.waitForTimeout(5000);
  await see(s,'V3 after Generate'); log('generated in s',Math.round((Date.now()-t)/1000)); const c=s.frames.filter(f=>f.event==='note.context').pop(); log('context',JSON.stringify(c&&{basis:c.basis,prompt:c.prompt})); log('console',JSON.stringify(s.cons.filter(x=>x.startsWith('[note.context]')).slice(-1)).slice(0,500)); log('sign disabled',await s.page.getByRole('button',{name:/Sign to EMR/}).first().isDisabled().catch(()=>null)); await shot(s,'04-visit3-note-after-generate'); await s.page.locator('[data-slot="earlier-visit-recap"]').first().screenshot({path:`${out}/05-recap-visit1.png`}).catch(()=>{}); saveFrames(s); fs.writeFileSync(`${out}/note-context.console.txt`,s.cons.filter(x=>x.startsWith('[note.context]')).join('\n')); await s.ctx.close();
}
{const s=await open('e4',`${run}-e4`,4); await s.page.waitForTimeout(12000); await see(s,'V4 ready'); await s.page.screenshot({path:`${out}/06-visit4-ready.png`}); saveFrames(s); await s.ctx.close();}
HIST=[]; regNow=`A440N${Date.now().toString().slice(-6)}`;
{const s=await open('nohist',`${run}-n1`,1); await s.page.waitForTimeout(12000); await see(s,'No-history launch'); await s.page.screenshot({path:`${out}/07-no-history-launch.png`}); await s.ctx.close();}
await b.close(); log('done',reg,regNow);
