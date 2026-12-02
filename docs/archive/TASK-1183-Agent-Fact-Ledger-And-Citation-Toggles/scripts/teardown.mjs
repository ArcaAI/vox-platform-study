// TASK-1183 live proof, teardown: undo exactly what setup.mjs created (UAT tenant). Least destructive options:
// remove the two department assignments, deprecate the two workflows, archive the two agents. Nothing else is touched.
import fs from 'node:fs';
import path from 'node:path';
import { call, unwrap } from '../../TASK-1118-ArcaAI-UAT-Tenant-E2E/scripts/lib.mjs';
import { taToken } from '../../TASK-1118-ArcaAI-UAT-Tenant-E2E/scripts/ta.mjs';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const rec = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'evidence', 'setup.json'), 'utf8'));
const token = await taToken();
const out = {};
for (const arm of ['on', 'off']) {
  const r = rec[arm];
  const o = (out[arm] = {});
  o.assignmentDelete = (await call('DELETE', `/admin/workflow-assignments/${r.assignmentId}`, { token })).status;
  const dep = await call('POST', `/admin/workflow-definitions/${r.workflowId}/deprecate`, { token, body: {} });
  o.workflowDeprecate = { status: dep.status, err: dep.status >= 300 ? dep.body?.message : undefined };
  const arc = await call('POST', `/admin/agents/${r.agentSlug}/archive`, { token, body: {} });
  o.agentArchive = { status: arc.status, err: arc.status >= 300 ? arc.body?.message : undefined };
}
// Verify the restore: routing and the original objects.
const as = unwrap(await call('GET', '/admin/workflow-assignments?limit=100', { token }));
const list = Array.isArray(as) ? as : as.items;
out.verify = {
  assignmentsLeft: list.filter((x) => /t1183/.test(x.workflowDefinitionSlug)).length,
  totalAssignments: list.length,
  radLabAssignments: list.filter((x) => [rec.on.deptId, rec.off.deptId].includes(x.scopeId)).length,
  tenantDefault: list.find((x) => x.scope === 'TENANT')?.workflowDefinitionSlug,
};
const ag = await call('GET', '/admin/agents/01a1d886-ec8e-73c5-b586-e6996b209381', { token });
out.verify.casenoteFinalization = { status: unwrap(ag).status, active: unwrap(ag).isActive, versionNumber: unwrap(ag).versionNumber, parameters: unwrap(ag).parameters };
fs.writeFileSync(path.join(HERE, '..', 'evidence', 'teardown.json'), JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
