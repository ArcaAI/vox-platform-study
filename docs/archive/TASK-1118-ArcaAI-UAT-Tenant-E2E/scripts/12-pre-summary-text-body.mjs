// TASK-1118 — the catalogue types the pre-summary input as `unknown`, so prove live that the ALaaS job's exact
// body ({ text, variables, context }, department-pre-summary-job.service.ts) is accepted by the UAT tenant's agents.
import fs from 'node:fs';
import path from 'node:path';
import { call, unwrap, saveResult, textStats, ROOT } from './lib.mjs';
import { saToken } from './verify-sa.mjs';

const { token } = await saToken();
const h = { 'X-Service-Account-Token': token };
const d = JSON.parse(fs.readFileSync(path.join(ROOT, 'testdata', 'GEN.json'), 'utf8'));
const context = {
  current_department: d.department_name, visit_type: 'revisit', safe_age: String(d.patient.age), safe_dob: d.patient.dob,
  safe_gender: d.patient.gender, safe_vitals: '', formatted_test_results: '',
  formatted_previous_visits: d.previous_case_notes.slice(0, 2).map((n) => n.text).join('\n\n'), language_name: 'English',
};
const out = [];
for (const slug of ['case-notes-pre-summary', 'uat-gen-pre-summary']) {
  const t0 = Date.now();
  const start = await call('POST', `/agents/${slug}/runs`, { headers: { ...h, 'Idempotency-Key': `tb-${slug}-${t0}` }, body: { text: 'Produce the pre-summary of the previous case notes provided above.', variables: context, context } });
  const runId = unwrap(start)?.runId ?? unwrap(start)?.id;
  let run; let result;
  for (let i = 0; runId && i < 40; i++) {
    await new Promise((r) => setTimeout(r, 5000));
    run = unwrap(await call('GET', `/agents/${slug}/runs/${runId}`, { headers: h }));
    if (/COMPLETED|FAILED|CANCELLED/i.test(run?.status ?? '')) break;
  }
  if (runId) result = unwrap(await call('GET', `/agents/${slug}/runs/${runId}/result`, { headers: h }));
  const text = result?.output?.text ?? result?.text ?? '';
  const row = { slug, startStatus: start.status, startError: start.status >= 300 ? start.body : undefined, runId, status: run?.status, sec: Math.round((Date.now() - t0) / 1000), output: textStats(text) };
  console.log(JSON.stringify(row).slice(0, 500));
  out.push(row);
}
saveResult('12-pre-summary-text-body.json', out);
