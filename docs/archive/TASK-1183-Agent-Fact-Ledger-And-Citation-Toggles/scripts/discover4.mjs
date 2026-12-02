// TASK-1183 read-only: workflow assignments and departments of the UAT tenant.
import { call, unwrap } from '../../TASK-1118-ArcaAI-UAT-Tenant-E2E/scripts/lib.mjs';
import { taToken } from '../../TASK-1118-ArcaAI-UAT-Tenant-E2E/scripts/ta.mjs';
const token = await taToken();
const a = unwrap(await call('GET', '/admin/workflow-assignments?limit=100', { token }));
for (const x of Array.isArray(a) ? a : a.items) console.log(JSON.stringify(x).slice(0, 400));
const d = unwrap(await call('GET', '/admin/departments?limit=100', { token }));
console.log((Array.isArray(d) ? d : d.items).map((x) => `${x.code}:${x.id}`).join(' '));
