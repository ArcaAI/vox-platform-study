// Stage 2: GEN document templates, prompt templates, agents and consultation workflow, as the tenant admin.
// Reuses the TASK-1118 content and `uat-*` slugs (slugs are per tenant) so the ALaaS catalogue matches unchanged.
import fs from 'node:fs';
import { UAT, call, unwrap, items, brief, state, save, result, tenantAdminToken } from './common.mjs';
const S = `${UAT}/scripts`;
const read = (p) => fs.readFileSync(`${S}/${p}`, 'utf8');
const s0 = state();
const token = await tenantAdminToken();
const rows = [];
const v = (name, required, description = '') => ({ name, type: 'string', required, description });
const PRE = [v('current_department', true, 'Department name'), v('visit_type', true, 'new-visit | revisit'), v('formatted_previous_visits', true, 'Prior case notes'), v('safe_age', false), v('safe_dob', false), v('safe_gender', false), v('safe_vitals', false), v('formatted_test_results', false), v('language_name', false)];
const SUM = [v('current_department', true, 'Department name'), v('visit_type', true, 'new-visit | revisit'), v('safe_age', false), v('safe_dob', false), v('safe_gender', false), v('formatted_vitals', false), v('pre_summary_text', false), v('prior_visit_summary', false)];
const ctx = (names) => Object.fromEntries(names.map((n) => [n, { path: `trigger.context.${n}` }]));
const PRE_NAMES = PRE.map((x) => x.name);
const SUM_NAMES = ['current_department', 'visit_type', 'safe_age', 'safe_dob', 'safe_gender', 'safe_vitals', 'pre_summary_text', 'prior_visit_summary'];
// document templates
for (const f of ['gen_new_visit', 'gen_revisit']) {
  const t = JSON.parse(read(`data/doc-templates/${f}.json`));
  const have = items(await call('GET', '/admin/document-templates?limit=200', { token })).find((x) => x.slug === t.slug);
  let id = have?.id;
  if (!id) { const r = await call('POST', '/admin/document-templates', { token, body: { slug: t.slug, name: t.name, description: t.description } }); if (r.status >= 300) { console.log('doc', f, r.status, brief(r)); process.exit(1); } id = unwrap(r).id; }
  const p = await call('POST', `/admin/document-templates/${id}/publish`, { token, body: { shape: t.shape, changeReason: 'TASK-1162 e2e' } });
  console.log('doc template', t.slug, p.status, p.status >= 300 ? brief(p) : '');
  rows.push({ kind: 'document-template', slug: t.slug, publish: p.status });
}
// prompt templates: approval screening is known to refuse identical text at random (TASK-1118 F-11), so retry
const specs = [
  ['pre:gen', { name: 'UAT General Medicine – Pre-summary', description: 'TASK-1162 e2e', content: read('data/prompts/pre-summary/gen.md'), category: 'SYSTEM', scope: 'DEPARTMENT_DEFAULT', departmentId: s0.departmentId, variables: PRE, tags: ['pre-summary', 'uat'] }],
  ['sum:gen:new_visit', { name: 'UAT General Medicine – Summary (New / Referral)', description: 'TASK-1162 e2e', content: read('data/prompts/summary/gen_new_visit.md'), category: 'SUMMARY', scope: 'DEPARTMENT_DEFAULT', departmentId: s0.departmentId, variables: SUM, tags: ['summary', 'uat'] }],
  ['sum:gen:revisit', { name: 'UAT General Medicine – Summary (Follow-up)', description: 'TASK-1162 e2e', content: read('data/prompts/summary/gen_revisit.md'), category: 'SUMMARY', scope: 'DEPARTMENT_DEFAULT', departmentId: s0.departmentId, variables: SUM, tags: ['summary', 'uat'] }],
];
const tpl = { ...(s0.templates ?? {}) };
const existing = items(await call('GET', '/admin/prompt-templates?limit=200', { token }));
await Promise.all(specs.map(async ([key, body]) => {
  let t = existing.find((x) => x.name === body.name);
  if (!t) { const r = await call('POST', '/admin/prompt-templates', { token, body }); if (r.status >= 300) { console.log('prompt', key, r.status, brief(r)); return; } t = unwrap(r); }
  let status = t.status;
  for (let i = 0; i < 4 && status !== 'APPROVED'; i += 1) {
    const g = await call('GET', `/admin/prompt-templates/${t.id}`, { token });
    if (unwrap(g).status === 'APPROVED') { status = 'APPROVED'; break; }
    const a = await call('POST', `/admin/prompt-templates/${t.id}/approve`, { token, headers: { 'If-Match': g.headers.etag }, body: { reason: 'TASK-1162 e2e' } });
    status = a.status < 300 ? unwrap(a).status ?? 'APPROVED' : `${a.status}`;
    console.log('approve', key, 'try', i + 1, a.status, `${a.ms}ms`, a.status >= 300 ? brief(a).slice(0, 160) : '');
  }
  const d = unwrap(await call('GET', `/admin/prompt-templates/${t.id}`, { token }));
  tpl[key] = { id: t.id, status, version: d.currentVersionNumber ?? d.version ?? d.versionNumber ?? 1 };
  rows.push({ kind: 'prompt-template', key, status, version: tpl[key].version });
}));
save({ templates: tpl });
console.log(JSON.stringify(tpl).slice(0, 400));
if (Object.values(tpl).length < 3 || Object.values(tpl).some((t) => t.status !== 'APPROVED')) { result('02-tenant-content', rows); process.exit(2); }
// agents
const MODEL = { gemma: '80000000-0000-0000-0007-000000000004', ner: '80000000-0000-0000-0007-000000000010', asrMlEn: '80000000-0000-0000-0001-000000000018', asrEnMed: '80000000-0000-0000-0001-000000000024' };
const bind = (k) => ({ promptTemplateId: tpl[k].id, promptVersionNumber: tpl[k].version });
const gen = { maxTokens: 8192, temperature: 0, reasoning: { enabled: false } };
const agents = [
  { slug: 'uat-gen-pre-summary', name: 'General Medicine – Pre-summary Abstractor', description: 'TASK-1162 e2e', task: 'TEXT_GENERATION', modelId: MODEL.gemma, instruction: { ...bind('pre:gen'), variables: ctx(PRE_NAMES) }, parameters: { generation: { ...gen, maxTokens: 12288 }, responseFormat: 'text' }, tags: ['capability:pre-summary', 'department:gen'] },
  { slug: 'uat-gen-summary-new-visit', name: 'General Medicine – Summary Abstractor (New / Referral)', description: 'TASK-1162 e2e', task: 'TEXT_GENERATION', modelId: MODEL.gemma, instruction: { ...bind('sum:gen:new_visit'), variables: ctx(SUM_NAMES), documentTemplate: { slug: 'uat_gen_new_visit' } }, parameters: { generation: gen, responseFormat: 'text' }, tags: ['capability:summarization', 'department:gen', 'visit:new-visit'] },
  { slug: 'uat-gen-summary-revisit', name: 'General Medicine – Summary Abstractor (Follow-up)', description: 'TASK-1162 e2e', task: 'TEXT_GENERATION', modelId: MODEL.gemma, instruction: { ...bind('sum:gen:revisit'), variables: ctx(SUM_NAMES), documentTemplate: { slug: 'uat_gen_revisit' } }, parameters: { generation: gen, responseFormat: 'text' }, tags: ['capability:summarization', 'department:gen', 'visit:revisit'] },
  { slug: 'uat-medical-ner', name: 'Medical NER – Clinical Entities', description: 'TASK-1162 e2e', task: 'NAMED_ENTITY_RECOGNITION', modelId: MODEL.ner, tags: ['capability:ner'] },
  { slug: 'uat-realtime-scribe', name: 'Realtime Scribe – Malayalam/English', description: 'TASK-1162 e2e', task: 'SPEECH_TO_TEXT', modelId: MODEL.asrMlEn, fallbacks: [{ modelId: MODEL.asrEnMed, enabled: true }], tags: ['capability:scribe'] },
];
const haveAgents = Object.fromEntries(items(await call('GET', '/admin/agents?limit=300', { token })).map((a) => [a.slug, a]));
let bad = 0;
for (const spec of agents) {
  let a = haveAgents[spec.slug];
  if (!a) { const c = await call('POST', '/admin/agents', { token, body: spec }); if (c.status >= 300) { console.log('agent', spec.slug, c.status, brief(c)); bad += 1; continue; } a = unwrap(c); }
  if (a.status === 'PUBLISHED' && a.isActive) { rows.push({ kind: 'agent', slug: spec.slug, publish: 'exists' }); continue; }
  const p = await call('POST', `/admin/agents/${a.id}/publish`, { token, body: { activate: true } });
  console.log('agent', spec.slug, 'publish', p.status, p.status >= 300 ? brief(p) : '');
  if (p.status >= 300) bad += 1;
  rows.push({ kind: 'agent', slug: spec.slug, publish: p.status });
}
if (bad) { result('02-tenant-content', rows); process.exit(3); }
// workflow: reuse the TASK-1118 graph builder
const src = read('08-workflows.mjs');
const fn = src.slice(src.indexOf('function graph(code)'), src.indexOf('const only = process.argv'));
const ref = JSON.parse(fs.readFileSync(`${UAT}/results/08-reference-arcaai-surg-workflow.json`, 'utf8'));
const refNode = (id) => structuredClone(ref.graph.nodes.find((n) => n.id === id));
const graph = new Function('SCHEMA_ID', 'refNode', `${fn}; return graph;`)(s0.schemaId, refNode);
const slug = 'uat-gen-consultation';
const haveW = items(await call('GET', '/admin/workflow-definitions?limit=200', { token })).find((w) => w.slug === slug);
let id = haveW?.id;
if (!id) { const r = await call('POST', '/admin/workflow-definitions', { token, body: { slug, name: 'General Medicine Consultation (ALaaSv3)', description: 'TASK-1162 e2e', paletteKey: 'core', graph: graph('GEN') } }); if (r.status >= 300) { console.log('workflow', r.status, brief(r)); process.exit(4); } id = unwrap(r).id; }
const p = await call('POST', `/admin/workflow-definitions/${id}/publish`, { token, body: { activate: true } });
console.log('workflow publish', p.status, p.status >= 300 ? brief(p) : '');
const asg = await call('POST', '/admin/workflow-assignments', { token, body: { scope: 'DEPARTMENT', scopeId: s0.departmentId, paletteKey: 'core', workflowDefinitionSlug: slug, reason: 'TASK-1162 e2e' } });
console.log('assignment', asg.status, asg.status >= 300 ? brief(asg) : '');
rows.push({ kind: 'workflow', slug, publish: p.status, assign: asg.status });
save({ workflowId: id });
result('02-tenant-content', rows);
