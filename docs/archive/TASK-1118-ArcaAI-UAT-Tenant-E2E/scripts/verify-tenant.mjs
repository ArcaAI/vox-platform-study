import { login, call, unwrap, saveResult } from './lib.mjs';
import fs from 'node:fs';
const T = '01a19875-be86-7b6d-a38a-0bba2d846d90';
const { token } = await login('super', process.env.HOPE_USER, process.env.HOPE_PASS);
const out = {};
for (const [k, p] of Object.entries({
  users: `/admin/users?limit=50`,
  agents: `/admin/agents?limit=200`,
  workflows: `/admin/workflow-definitions?limit=200`,
  schemas: `/admin/consultation-context-schemas?limit=50`,
  departments: `/admin/departments?limit=100`,
  promptTemplates: `/admin/prompt-templates?limit=200`,
  documentTemplates: `/admin/document-templates?limit=200`,
})) {
  const r = await call('GET', p, { token, tenant: T });
  const d = unwrap(r); const items = Array.isArray(d) ? d : d?.items ?? d?.data ?? [];
  out[k] = { status: r.status, count: items.length, sample: items.slice(0, 60).map((x) => x.slug ?? x.username ?? x.code ?? x.name) };
  console.log(k, r.status, items.length, JSON.stringify(out[k].sample).slice(0, 400));
}
saveResult('01-tenant-reference-set.json', out);
