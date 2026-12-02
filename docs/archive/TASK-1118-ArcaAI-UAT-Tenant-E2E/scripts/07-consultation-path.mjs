// TASK-1118 — the path ALaaSv3 really takes: open a consultation with the ALaaSv3 context (service account,
// clinician find-or-provision by staff id), then HOPE-rendered pre-summary and summary.
// Usage: node 07-consultation-path.mjs GEN,NEPH,ORTH [--encounters 1|2|3] [--tag t]
import fs from 'node:fs';
import path from 'node:path';
import { call, saveResult, textStats, unwrap, ROOT } from './lib.mjs';
import { saToken } from './verify-sa.mjs';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const codes = args[0].split(',');
const nEnc = Number(opt('--encounters', '3'));
const tag = opt('--tag', `cp-${Date.now()}`);
const { token } = await saToken();
const h = { 'X-Service-Account-Token': token };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(url, pick, maxMs = 600_000) {
  const t0 = Date.now(); let last; let n = 0;
  while (Date.now() - t0 < maxMs) {
    last = await call('GET', url, { headers: h });
    if (n++ % 10 === 0) console.log(`  poll ${url} → ${last.status} ${JSON.stringify(last.body).slice(0, 300)}`);
    const v = last.status === 200 ? pick(unwrap(last)) : null;
    if (v) return { ms: Date.now() - t0, value: v, raw: unwrap(last) };
    await sleep(4000);
  }
  return { ms: Date.now() - t0, value: null, raw: last?.body, status: last?.status };
}

async function one(code) {
  const d = JSON.parse(fs.readFileSync(path.join(ROOT, 'testdata', `${code}.json`), 'utf8'));
  const visit = nEnc === 2 && opt('--visit') === 'revisit' ? 'revisit' : 'new-visit';
  const encs = (visit === 'revisit' ? d.encounters_revisit : d.encounters_new_visit).slice(0, nEnc);
  const doctor = { doctor_id: `UAT-DR-${code}`, doctor_first_name: 'Uat', doctor_last_name: `${d.department_name.split(' ')[0]}doc` };
  const context = {
    encounter: { ...doctor, event_id: `${tag}-${code}-${visit}`, department_code: code, department_name: d.department_name, visit_type: visit, appointment_at: '2026-11-02T09:00:00+05:30' },
    patient: { patient_name: d.patient.patient_name, mrn: `MRN-${code}-0001`, age: String(d.patient.age), dob: d.patient.dob, gender: d.patient.gender },
    vitals: d.vitals,
    investigations: d.investigations,
    previous_case_notes: { notes: d.previous_case_notes.slice(0, 8).map(({ id, ...n }) => n) },
  };
  const rec = { tag, dept: code, visit, encounters: encs.length, steps: {} };
  const t0 = Date.now();
  const open = await call('POST', '/consultations/open', { headers: h, body: { patientId: `PAT-${code}-${tag}`, context } });
  const c = unwrap(open);
  rec.steps.open = { status: open.status, ms: open.ms, id: c?.id, departmentId: c?.departmentId, visitType: c?.visitType ?? c?.metadata?.visitType, clinicianUserId: c?.clinicianUserId ?? c?.doctorId, workflow: c?.workflowDefinitionSlug ?? c?.metadata?.workflowDefinitionSlug, summaryTrigger: c?.metadata?.summaryTrigger, err: open.status >= 300 ? open.body : undefined };
  if (open.status >= 300) return rec;
  const id = c.id;
  console.log(code, 'opened', id, JSON.stringify(rec.steps.open).slice(0, 400));

  // pre-summary — HOPE renders formatted_previous_visits from the stored previous_case_notes
  const ps = await call('POST', `/consultations/${id}/summary/pre-summary/async`, { headers: { ...h, 'Idempotency-Key': `${tag}-${code}-ps` }, body: {} });
  rec.steps.preSummaryEnqueue = { status: ps.status, ms: ps.ms, job: unwrap(ps)?.jobId, err: ps.status >= 300 ? ps.body : undefined };
  const psDone = await waitFor(`/consultations/${id}/summary/pre-summary/latest`, (b) => b?.content ?? b?.text ?? b?.summary ?? b?.sections);
  const psText = typeof psDone.value === 'string' ? psDone.value : JSON.stringify(psDone.value ?? '');
  rec.steps.preSummary = { waitedMs: psDone.ms, ...textStats(psText), status: psDone.status };
  rec.preSummary = psText;

  // stop (manual summary trigger requires STOPPED), then the summary from the supplied transcript(s)
  // A consultation that never captured stays OPEN on stop; start → stop is what makes it STOPPED (manual trigger).
  const sa = await call('POST', `/consultations/${id}/start`, { headers: h, body: {} });
  rec.steps.start = { status: sa.status, ms: sa.ms, err: sa.status >= 300 ? sa.body : undefined };
  // `summary/async {transcription}` is ignored once the encounter has its own (empty) STT transcript (F-17):
  // supply each encounter's text as a TRANSCRIPT context item of the open encounter instead.
  rec.steps.transcripts = [];
  for (const [i, e] of encs.entries()) {
    const t = await call('POST', `/consultations/${id}/context`, { headers: h, body: { type: 'TRANSCRIPT', kindKey: 'transcript', content: e.transcript, source: 'SYSTEM', metadata: { encounterLabel: `E${i + 1}`, testCase: e.id } } });
    rec.steps.transcripts.push({ status: t.status, ms: t.ms, words: textStats(e.transcript).words, err: t.status >= 300 ? t.body : undefined });
  }
  const st = await call('POST', `/consultations/${id}/stop`, { headers: h, body: { waitForFinal: false } });
  rec.steps.stop = { status: st.status, ms: st.ms, err: st.status >= 300 ? st.body : undefined };
  const transcription = encs.map((e, i) => `ENCOUNTER ${i + 1} of ${encs.length}:\n${e.transcript}`).join('\n\n');
  const sm = await call('POST', `/consultations/${id}/summary/async`, { headers: { ...h, 'Idempotency-Key': `${tag}-${code}-sum` }, body: {} });
  rec.steps.summaryEnqueue = { status: sm.status, ms: sm.ms, job: unwrap(sm)?.jobId, err: sm.status >= 300 ? sm.body : undefined };
  const smDone = await waitFor(`/consultations/${id}/summary/latest`, (b) => (b?.sections?.length || b?.content || b?.text) ? b : null);
  rec.summary = smDone.raw;
  // `sections` are {sectionKey,title,start,end} offsets into `content`; the note text is `content`.
  const sumText = smDone.value ? smDone.value.content ?? smDone.value.text ?? '' : '';
  rec.steps.summary = { waitedMs: smDone.ms, sections: smDone.value?.sections?.length, documentTemplateSlug: smDone.value?.documentTemplateSlug, agent: smDone.value?.agentSlug ?? smDone.value?.metadata?.agentSlug, ...textStats(sumText), status: smDone.status };
  rec.summaryText = sumText;
  rec.totalMs = Date.now() - t0;
  rec.input = { transcriptWords: textStats(transcription).words, notes: 8 };
  return rec;
}

const rows = await Promise.all(codes.map(async (c) => { const r = await one(c); saveResult(`consultation-path/${c}-${tag}.json`, r); return r; }));
console.table(rows.map((r) => ({ dept: r.dept, visit: r.visit, enc: r.encounters, open: r.steps.open?.status, prov: !!r.steps.open?.clinicianUserId, ps: r.steps.preSummaryEnqueue?.status, psSec: r.steps.preSummary ? +(r.steps.preSummary.waitedMs / 1000).toFixed(1) : null, psWords: r.steps.preSummary?.words, stop: r.steps.stop?.status, sum: r.steps.summaryEnqueue?.status, sumSec: r.steps.summary ? +(r.steps.summary.waitedMs / 1000).toFixed(1) : null, sections: r.steps.summary?.sections, sumWords: r.steps.summary?.words, totalSec: r.totalMs ? +(r.totalMs / 1000).toFixed(1) : null })));
for (const r of rows) for (const [k, v] of Object.entries(r.steps)) if (v?.err) console.log(r.dept, k, JSON.stringify(v.err).slice(0, 400));
