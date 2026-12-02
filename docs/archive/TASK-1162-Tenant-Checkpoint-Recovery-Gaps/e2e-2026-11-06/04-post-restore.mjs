// After the restore: who can still sign in, is the lock gone, what does the checkpoint list hold.
import { call, unwrap, items, state, result, superToken, tenantAdminToken } from './common.mjs';
const s = state(); const sup = await superToken(); const base = `/admin/tenants/${s.tenantId}/checkpoints`; const o = {};
const d = await call('POST', '/auth/login', { body: { username: 'ckpt_doctor_a', password: s.users[0].password, tenantKey: s.tenantKey } }); o.doctorLogin = d.status;
const n = s.users.find((u) => u.username === 'ckpt_nurse');
o.deletedUserLogin = (await call('POST', '/auth/login', { body: { username: n.username, password: n.password, tenantKey: s.tenantKey } })).status;
const sa = await call('POST', '/auth/service-token', { body: { clientId: s.serviceAccount.clientId, clientSecret: s.serviceAccount.clientSecret } }); o.serviceToken = sa.status;
const h = { 'X-Service-Account-Token': unwrap(sa)?.accessToken };
o.saReadAgents = (await call('GET', '/agents', { headers: h })).status;
const ta = await tenantAdminToken();
const dep = unwrap(await call('GET', `/admin/departments/${s.departmentId}`, { token: ta })); o.departmentDescription = dep.description;
o.writeAfterRestore = (await call('POST', '/admin/departments', { token: ta, body: { code: 'GEN', name: 'General Medicine' } })).status; // 409 duplicate or limit, never a lock refusal
const list = items(await call('GET', `${base}?limit=50`, { token: sup, tenant: s.tenantId }));
o.checkpoints = list.map((c) => ({ label: c.label, kind: c.kind, origin: c.origin, status: c.status, failureReason: c.failureReason, sizeBytes: c.sizeBytes }));
const r = unwrap(await call('GET', `${base}/restores/${s.restoreId}`, { token: sup, tenant: s.tenantId })); o.restore = { status: r.status, lockAcquiredAt: r.lockAcquiredAt, lockReleasedAt: r.lockReleasedAt, warnings: r.warnings };
result('04-post-restore', o); console.log(JSON.stringify(o, null, 0));
