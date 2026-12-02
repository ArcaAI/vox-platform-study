// Read-only picture of the tenant: stable fields per record, so two snapshots can be compared.
import crypto from 'node:crypto';
import { call, items, state, superToken, tenantAdminToken } from './common.mjs';
const VOLATILE = /^(updatedAt|lastUsedAt|lastLoginAt|version|etag|createdAt|deletedAt|lastLogin.*|.*At)$/;
const clean = (x) => Object.fromEntries(Object.entries(x).filter(([k]) => !VOLATILE.test(k)).sort(([a], [b]) => a.localeCompare(b)));
const hash = (x) => crypto.createHash('sha256').update(JSON.stringify(clean(x))).digest('hex').slice(0, 12);
export const LISTS = { users: '/admin/users?limit=100', departments: '/admin/departments?limit=100', agents: '/admin/agents?limit=300', promptTemplates: '/admin/prompt-templates?limit=200', documentTemplates: '/admin/document-templates?limit=200', workflows: '/admin/workflow-definitions?limit=200', workflowAssignments: '/admin/workflow-assignments?limit=200', contextSchemas: '/admin/consultation-context-schemas?limit=100', apiKeys: '/admin/api-keys?limit=50' };
export async function snapshot() {
  const s = state(); const token = await tenantAdminToken(); const sup = await superToken();
  const out = {};
  for (const [k, p] of Object.entries(LISTS)) {
    const r = await call('GET', p, { token });
    const rows = items(r);
    out[k] = { status: r.status, count: rows.length, rows: Object.fromEntries(rows.map((x) => [x.id, { label: x.slug ?? x.username ?? x.code ?? x.name ?? x.keyName, name: x.name ?? x.displayName, status: x.status, hash: hash(x) }])) };
  }
  const sa = await call('GET', `/admin/service-accounts?limit=50`, { token: sup, tenant: s.tenantId });
  const mine = items(sa).filter((x) => x.tenantId === s.tenantId);
  out.serviceAccounts = { status: sa.status, count: mine.length, rows: Object.fromEntries(mine.map((x) => [x.id, { label: x.displayName, status: x.resourceStatus }])) };
  const c = await call('GET', '/admin/consultations?limit=100', { token });
  const cons = items(c);
  out.consultations = { status: c.status, count: cons.length, rows: Object.fromEntries(cons.map((x) => [x.id, { label: x.externalRef ?? x.eventId ?? x.id, status: x.status, hash: hash(x) }])) };
  return out;
}
if (process.argv[1].endsWith('snapshot.mjs')) { const x = await snapshot(); console.log(Object.entries(x).map(([k, v]) => `${k}:${v.status}:${v.count}`).join('  ')); }
