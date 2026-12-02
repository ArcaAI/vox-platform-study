// Activities 2.5/2.6 — one approved PromptTemplate per abstractor agent (variables bind only to a template-bound instruction).
import fs from 'node:fs';
import { call, unwrap, saveResult } from './lib.mjs';
import { taToken } from './ta.mjs';
import { DEPTS } from './depts.mjs';
const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const v = (name, required, description) => ({ name, type: 'string', required, description });
const PRE_VARS = [v('current_department', true, 'Department name'), v('visit_type', true, 'new-visit | revisit'), v('formatted_previous_visits', true, 'Prior case notes, rendered by HOPE from previous_case_notes'),
  v('safe_age', false, 'Age or Unknown'), v('safe_dob', false, 'DOB or Unknown'), v('safe_gender', false, 'Gender or Unknown'), v('safe_vitals', false, 'Vitals or Not available'), v('formatted_test_results', false, 'Investigations'), v('language_name', false, 'Output language name')];
const SUM_VARS = [v('current_department', true, 'Department name'), v('visit_type', true, 'new-visit | revisit'), v('safe_age', false, ''), v('safe_dob', false, ''), v('safe_gender', false, ''),
  v('formatted_vitals', false, 'Vitals'), v('pre_summary_text', false, 'Pre-summary of prior visits'), v('prior_visit_summary', false, 'Same-day earlier encounter summary')];
const token = await taToken();
const depts = unwrap(await call('GET', '/admin/departments?limit=100', { token }));
const deptId = Object.fromEntries((Array.isArray(depts) ? depts : depts.items).map((d) => [d.code, d.id]));
const existing = unwrap(await call('GET', '/admin/prompt-templates?limit=200', { token }));
const byName = Object.fromEntries((Array.isArray(existing) ? existing : existing.items).map((t) => [t.name, t]));
const specs = [];
for (const [code, name] of DEPTS) {
  const c = code.toLowerCase();
  specs.push({ key: `pre:${c}`, body: { name: `UAT ${name} – Pre-summary`, description: `Pre-summary abstractor prompt for ${name} (seed pre-summary + department focus). TASK-1118.`, content: read(`./data/prompts/pre-summary/${c}.md`), category: 'SYSTEM', scope: 'DEPARTMENT_DEFAULT', departmentId: deptId[code], variables: PRE_VARS, tags: ['pre-summary', 'uat'] } });
  for (const [file, label] of [['new_visit', 'New / Referral'], ['revisit', 'Follow-up']]) {
    specs.push({ key: `sum:${c}:${file}`, body: { name: `UAT ${name} – Summary (${label})`, description: `Summary abstractor prompt for ${name} ${label}, from ALaaSDocs. TASK-1118.`, content: read(`./data/prompts/summary/${c}_${file}.md`), category: 'SUMMARY', scope: 'DEPARTMENT_DEFAULT', departmentId: deptId[code], variables: SUM_VARS, tags: ['summary', 'uat'] } });
  }
}
const ids = {}; const rows = [];
for (const s of specs) {
  let t = byName[s.body.name];
  let created = 'exists';
  if (!t) {
    const r = await call('POST', '/admin/prompt-templates', { token, body: s.body });
    if (r.status >= 300) { rows.push({ key: s.key, create: r.status, err: JSON.stringify(r.body?.subErrors ?? r.body?.message).slice(0, 250) }); continue; }
    t = unwrap(r); created = r.status;
  }
  let approve = t.status;
  if (t.status !== 'APPROVED') {
    const g = await call('GET', `/admin/prompt-templates/${t.id}`, { token });
    const a = await call('POST', `/admin/prompt-templates/${t.id}/approve`, { token, headers: { 'If-Match': g.headers.etag }, body: { reason: 'TASK-1118 UAT tenant setup' } });
    approve = a.status >= 300 ? `${a.status} ${JSON.stringify(a.body?.message).slice(0, 150)}` : unwrap(a).status ?? a.status;
  }
  ids[s.key] = t.id;
  rows.push({ key: s.key, id: t.id, create: created, approve, chars: s.body.content.length });
}
console.table(rows);
fs.writeFileSync(new URL('./data/prompt-template-ids.json', import.meta.url), JSON.stringify(ids, null, 2));
saveResult('05-prompt-templates.json', rows);
