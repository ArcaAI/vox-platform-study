// TASK-1183 teardown, part 2: the assignment DELETE needs If-Match (428 in part 1). Removes only the two proof assignments.
import fs from 'node:fs';
import path from 'node:path';
import { call, unwrap } from '../../TASK-1118-ArcaAI-UAT-Tenant-E2E/scripts/lib.mjs';
import { taToken } from '../../TASK-1118-ArcaAI-UAT-Tenant-E2E/scripts/ta.mjs';
const HERE = path.dirname(new URL(import.meta.url).pathname);
const rec = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'evidence', 'setup.json'), 'utf8'));
const token = await taToken();
const out = {};
for (const arm of ['on', 'off']) {
  const id = rec[arm].assignmentId;
  const list = unwrap(await call('GET', '/admin/workflow-assignments?limit=100', { token }));
  const row = (Array.isArray(list) ? list : list.items).find((x) => x.id === id);
  out[arm] = { found: Boolean(row), slug: row?.workflowDefinitionSlug };
  if (row) out[arm].delete = (await call('DELETE', `/admin/workflow-assignments/${id}`, { token, headers: { 'If-Match': `"${row.version}"` } })).status;
}
const list = unwrap(await call('GET', '/admin/workflow-assignments?limit=100', { token }));
const items = Array.isArray(list) ? list : list.items;
out.verify = { total: items.length, t1183Left: items.filter((x) => /t1183/.test(x.workflowDefinitionSlug)).length, tenantDefault: items.find((x) => x.scope === 'TENANT')?.workflowDefinitionSlug };
fs.writeFileSync(path.join(HERE, '..', 'evidence', 'teardown2.json'), JSON.stringify(out, null, 2));
console.log(JSON.stringify(out));
