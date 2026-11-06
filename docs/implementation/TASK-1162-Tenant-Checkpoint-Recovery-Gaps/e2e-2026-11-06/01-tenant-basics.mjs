// Stage 1: tenant + admin, department, users, service account, API key, context schema.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { UAT, call, unwrap, items, brief, state, save, result, superToken, tenantAdminToken } from './common.mjs';
const pw = () => `Ck1-${crypto.randomBytes(15).toString('base64url')}!a`;
const log = (...a) => console.log(...a);
const rows = [];
const sup = await superToken();
let s = state();
if (!s.tenantId) {
  const tenantKey = 'ckpt-e2e-1106';
  const tenantAdmin = { username: 'ckpt_admin', password: pw(), email: 'ckpt-admin@example.test' };
  const r = await call('POST', '/admin/tenants/provision', { token: sup, body: { tenantName: 'Checkpoint E2E 2026-11-06', tenantKey, admin: { mode: 'new-local', ...tenantAdmin } } });
  log('provision', r.status, r.status >= 300 ? brief(r) : '');
  if (r.status >= 300) process.exit(1);
  const b = unwrap(r);
  s = save({ tenantId: b.tenant?.id ?? b.tenantId ?? b.id, tenantKey, tenantName: 'Checkpoint E2E 2026-11-06', tenantAdmin });
  rows.push({ step: 'provision', status: r.status, ms: r.ms, tenantId: s.tenantId, keys: Object.keys(b) });
}
log('tenant', s.tenantId);
const ta = await tenantAdminToken();
log('tenant admin login ok');
// department
if (!s.departmentId) {
  const have = items(await call('GET', '/admin/departments?limit=100', { token: ta })).find((d) => d.code === 'GEN');
  const r = have ? null : await call('POST', '/admin/departments', { token: ta, body: { code: 'GEN', name: 'General Medicine', description: 'Checkpoint e2e department.' } });
  if (r && r.status >= 300) { log('dept', r.status, brief(r)); process.exit(1); }
  s = save({ departmentId: have?.id ?? unwrap(r).id });
}
log('department', s.departmentId);
// users
if (!s.users?.every((u) => u.status < 300)) {
  const roles = items(await call('GET', '/admin/rbac/roles?limit=100', { token: ta }));
  log('roles', roles.map((x) => x.name ?? x.slug).join(','));
  const role = (n) => roles.find((x) => x.name === n)?.id;
  const users = [];
  for (const [username, staff, roleName] of [['ckpt_doctor_a', 'CK-DR-1', 'DOCTOR'], ['ckpt_doctor_b', 'CK-DR-2', 'DOCTOR'], ['ckpt_nurse', 'CK-RN-1', 'NURSE']]) {
    const password = pw();
    const r = await call('POST', '/admin/users', { token: ta, body: { username, password, email: `${username}@example.test`, externalId: staff, roleId: role(roleName), departmentId: s.departmentId, isPrimaryDepartment: true } });
    log('user', username, r.status, r.status >= 300 ? brief(r) : '');
    users.push({ username, password, id: unwrap(r)?.id, externalId: staff, status: r.status });
  }
  s = save({ users });
}
// service account (platform admin only, finding F-04 of TASK-1118)
if (!s.serviceAccount) {
  const scopes = JSON.parse(fs.readFileSync(`${UAT}/results/02-service-account-probe.json`, 'utf8')).grantedScopes;
  const r = await call('POST', '/admin/service-accounts', { token: sup, tenant: s.tenantId, body: { displayName: 'Checkpoint E2E ALaaS', description: 'TASK-1162 cluster e2e broker', scopes, tenantId: s.tenantId } });
  log('service account', r.status, r.status >= 300 ? brief(r) : '');
  if (r.status < 300) { const b = unwrap(r); s = save({ serviceAccount: { id: b.id ?? b.serviceAccount?.id, clientId: b.clientId ?? b.serviceAccount?.clientId, clientSecret: b.clientSecret ?? b.secret, scopes: scopes.length, keys: Object.keys(b) } }); }
}
// API key
if (!s.apiKey) {
  const r = await call('POST', '/admin/api-keys', { token: ta, body: { keyName: 'ckpt-e2e-key', description: 'TASK-1162 cluster e2e', scopes: ['tenant:context-schema:read', 'agent:definition:read', 'workflow:definition:read'] } });
  log('api key', r.status, r.status >= 300 ? brief(r) : '');
  if (r.status < 300) { const b = unwrap(r); s = save({ apiKey: { id: b.id ?? b.apiKey?.id, prefix: b.keyPrefix ?? b.prefix, key: b.key ?? b.apiKey ?? b.plainKey, keys: Object.keys(b) } }); }
}
// context schema
if (!s.schemaId) {
  const definition = JSON.parse(fs.readFileSync(`${UAT}/scripts/data/alaasv3_consultation.definition.json`, 'utf8'));
  const c = await call('POST', '/admin/consultation-context-schemas', { token: ta, body: { slug: 'alaasv3_consultation', name: 'ALaaSv3 consultation', description: 'Checkpoint e2e schema', isDefault: true } });
  log('schema create', c.status, c.status >= 300 ? brief(c) : '');
  if (c.status >= 300) process.exit(1);
  const id = unwrap(c).id;
  const p = await call('POST', `/admin/consultation-context-schemas/${id}/publish`, { token: ta, body: { definition, changeReason: 'TASK-1162 e2e' } });
  log('schema publish', p.status, p.status >= 300 ? brief(p) : '');
  const g = await call('GET', `/admin/consultation-context-schemas/${id}`, { token: ta });
  const d = unwrap(g);
  if (!d.isDefault) { const u = await call('PATCH', `/admin/consultation-context-schemas/${id}`, { token: ta, headers: { 'If-Match': g.headers.etag }, body: { isDefault: true, expectedVersion: d.version } }); log('schema default', u.status, u.status >= 300 ? brief(u) : ''); }
  if (p.status < 300) s = save({ schemaId: id });
}
const out = state();
result('01-tenant-basics', { tenantId: out.tenantId, tenantKey: out.tenantKey, departmentId: out.departmentId, users: out.users?.map(({ password, ...u }) => u), serviceAccount: out.serviceAccount && { id: out.serviceAccount.id, scopes: out.serviceAccount.scopes, hasSecret: !!out.serviceAccount.clientSecret, keys: out.serviceAccount.keys }, apiKey: out.apiKey && { id: out.apiKey.id, prefix: out.apiKey.prefix, hasKey: !!out.apiKey.key, keys: out.apiKey.keys }, schemaId: out.schemaId, rows });
console.log(JSON.stringify({ sa: !!out.serviceAccount?.clientSecret, saKeys: out.serviceAccount?.keys, key: !!out.apiKey?.key, keyKeys: out.apiKey?.keys, schema: out.schemaId }));
