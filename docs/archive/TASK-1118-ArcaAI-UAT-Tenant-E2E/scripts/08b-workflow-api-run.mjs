// Activity 2.8 test — run a department consultation workflow on the API trigger (transcript supplied as text),
// follow it node by node, approve the clinician-review gate, read the case note.
// Usage: node 08b-workflow-api-run.mjs NEPH [new-visit|revisit]
import fs from 'node:fs';
import path from 'node:path';
import { call, saveResult, textStats, unwrap, ROOT } from './lib.mjs';
import { saToken } from './verify-sa.mjs';

const code = process.argv[2] ?? 'NEPH';
const visit = process.argv[3] ?? 'new-visit';
const d = JSON.parse(fs.readFileSync(path.join(ROOT, 'testdata', `${code}.json`), 'utf8'));
const encs = visit === 'revisit' ? d.encounters_revisit : d.encounters_new_visit;
const slug = `uat-${code.toLowerCase()}-consultation`;
const { token } = await saToken();
const h = { 'X-Service-Account-Token': token };
const tag = `wf-${Date.now()}`;
// The trigger validates the run payload against the context schema: kinds sit at the ROOT of `input`.
const input = {
  ...{
    encounter: { doctor_id: `UAT-DR-${code}`, doctor_first_name: 'Uat', doctor_last_name: 'Doctor', event_id: `${tag}-${code}`, department_code: code, visit_type: visit },
    patient: { patient_name: d.patient.patient_name, age: String(d.patient.age), dob: d.patient.dob, gender: d.patient.gender },
    vitals: d.vitals,
    investigations: d.investigations,
    previous_case_notes: { notes: d.previous_case_notes.slice(0, 8).map(({ id, ...n }) => n) },
  },
  transcript: encs.map((e, i) => `ENCOUNTER ${i + 1}:\n${e.transcript}`).join('\n\n'),
};
const t0 = Date.now();
const start = await call('POST', `/workflows/${slug}/runs`, { headers: { ...h, 'Idempotency-Key': tag }, body: { input } });
const runId = unwrap(start)?.runId;
console.log('start', start.status, runId, start.status >= 300 ? JSON.stringify(start.body).slice(0, 500) : '');
const rec = { tag, slug, visit, start: { status: start.status, ms: start.ms, body: start.status >= 300 ? start.body : undefined }, polls: [], reviews: [] };
if (runId) {
  let run;
  for (let i = 0; i < 180; i++) {
    run = unwrap(await call('GET', `/workflows/${slug}/runs/${runId}`, { headers: h }));
    const st = run?.status;
    if (i % 6 === 0) console.log(`  t+${Math.round((Date.now() - t0) / 1000)}s ${st} ${JSON.stringify(run?.nodes ?? run?.nodeStates ?? run?.progress ?? '').slice(0, 300)}`);
    if (/PAUSED|WAITING|AWAITING/i.test(st ?? '')) {
      const nodeId = run?.pendingReview?.nodeId ?? 'n_review';
      const dec = await call('POST', `/workflows/${slug}/runs/${runId}/reviews/${nodeId}/decide`, { headers: h, body: { decision: 'approved', comment: 'TASK-1118 automated approval' } });
      rec.reviews.push({ atSec: Math.round((Date.now() - t0) / 1000), nodeId, status: dec.status, body: dec.status >= 300 ? dec.body : undefined });
      console.log('  review decide', dec.status, JSON.stringify(dec.body).slice(0, 300));
    }
    if (/COMPLETED|FAILED|CANCELLED/i.test(st ?? '')) break;
    await new Promise((r) => setTimeout(r, 5000));
  }
  rec.run = run;
  const res = await call('GET', `/workflows/${slug}/runs/${runId}/result`, { headers: h });
  rec.result = unwrap(res);
  const note = rec.result?.output?.case_note ?? rec.result?.case_note ?? rec.result?.output?.text ?? '';
  rec.caseNote = note;
  rec.metrics = { totalSec: Math.round((Date.now() - t0) / 1000), status: run?.status, transcriptWords: textStats(input.transcript).words, caseNote: textStats(note) };
  console.log('final', run?.status, JSON.stringify(rec.metrics), '\n', String(note).slice(0, 1200));
}
saveResult(`workflows/${code}-${visit}-${tag}.json`, rec);
