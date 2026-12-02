// Re-pin DRAFT UAT agents to the approved prompt-template version (data/prompt-template-versions.json) and publish+activate.
import fs from 'node:fs';
import { call, unwrap, saveResult } from './lib.mjs';
import { taToken } from './ta.mjs';
const ids = JSON.parse(fs.readFileSync(new URL('./data/prompt-template-ids.json', import.meta.url)));
const vers = JSON.parse(fs.readFileSync(new URL('./data/prompt-template-versions.json', import.meta.url)));
const ctx = (names) => Object.fromEntries(names.map((n) => [n, { path: `trigger.context.${n}` }]));
const SUM_VARS = ['current_department', 'visit_type', 'safe_age', 'safe_dob', 'safe_gender', 'safe_vitals', 'pre_summary_text', 'prior_visit_summary'];
const byTpl = Object.fromEntries(Object.entries(ids).map(([k, id]) => [id, k]));
const token = await taToken();
const list = unwrap(await call('GET', '/admin/agents?limit=300', { token }));
const rows = [];
for (const a of (Array.isArray(list) ? list : list.items).filter((x) => x.slug.startsWith('uat-'))) {
  const g = await call('GET', `/admin/agents/${a.id}`, { token });
  const d = unwrap(g);
  if (d.status === 'PUBLISHED' && d.isActive) continue;
  const key = byTpl[d.instruction?.promptTemplateId];
  let patch;
  if (key && vers[key] && d.instruction.promptVersionNumber !== vers[key]) {
    const u = await call('PATCH', `/admin/agents/${a.id}`, { token, headers: { 'If-Match': g.headers.etag }, body: { instruction: { ...d.instruction, promptVersionNumber: vers[key], ...(key.startsWith('sum:') ? { variables: ctx(SUM_VARS) } : {}) }, expectedVersion: Number(String(g.headers.etag).replace(/\D/g, '')) } });
    patch = u.status >= 300 ? `${u.status} ${JSON.stringify(u.body?.subErrors ?? u.body?.findings ?? u.body?.message).slice(0, 200)}` : u.status;
  }
  const p = await call('POST', `/admin/agents/${a.id}/publish`, { token, body: { activate: true } });
  rows.push({ slug: a.slug, patch, publish: p.status, err: p.status >= 300 ? JSON.stringify(p.body?.findings?.map((f) => f.message) ?? p.body?.message).slice(0, 220) : undefined });
}
console.table(rows);
saveResult(`05-pin-publish-${Date.now()}.json`, rows);
