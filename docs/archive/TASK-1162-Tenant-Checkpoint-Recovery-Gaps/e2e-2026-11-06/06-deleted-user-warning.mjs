// E-1 on the cluster: a user deleted after the checkpoint stays deleted and the restore names them.
// ckpt_nurse, deleted before this checkpoint, is the control and must not be named.
import crypto from 'node:crypto';
import { call, unwrap, items, brief, state, save, result, superToken, tenantAdminToken, adminPassword } from './common.mjs';
const s = state(); const T = s.tenantId; const base = `/admin/tenants/${T}/checkpoints`;
const sup = await superToken(); const ta = await tenantAdminToken(); const opts = { token: sup, tenant: T };
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const username = `ckpt_warn_${Date.now().toString().slice(-6)}`;
const roles = items(await call('GET', '/admin/rbac/roles?limit=100', { token: ta }));
const u = await call('POST', '/admin/users', { token: ta, body: { username, password: `Ck1-${crypto.randomBytes(12).toString('base64url')}!a`, email: `${username}@example.test`, roleId: roles.find((x) => x.name === 'NURSE').id, departmentId: s.departmentId, isPrimaryDepartment: true } });
console.log('create user', u.status, u.status >= 300 ? brief(u) : ''); if (u.status >= 300) process.exit(1);
const userId = unwrap(u).id;
const c = await call('POST', base, { ...opts, body: { label: 'e2e deleted user warning', includesMedia: false } });
console.log('checkpoint', c.status, c.status >= 300 ? brief(c) : ''); if (c.status >= 300) process.exit(1);
let cp; for (let i = 0; i < 120; i += 1) { cp = unwrap(await call('GET', `${base}/${unwrap(c).id}`, opts)); if (['READY', 'FAILED', 'CANCELLED'].includes(cp.status)) break; await sleep(3000); }
console.log('checkpoint status', cp.status); if (cp.status !== 'READY') process.exit(1);
const d = await call('DELETE', `/admin/users/${userId}`, { token: ta }); console.log('delete user', d.status);
const r = await call('POST', `${base}/${cp.id}/restore`, { ...opts, body: { categories: ['USERS_ACCESS'], reason: 'TASK-1162 E-1 cluster check', password: adminPassword(), confirmationName: s.tenantName } });
console.log('restore', r.status, r.status >= 300 ? brief(r) : ''); if (r.status >= 300) process.exit(1);
let x; for (let i = 0; i < 200; i += 1) { x = unwrap(await call('GET', `${base}/restores/${unwrap(r).id}`, opts)); if (/^(COMPLETED|FAILED|CANCELLED)/.test(x.status)) break; await sleep(3000); }
const w = (x.warnings ?? []).find((y) => y.code === 'USER_DELETED_NOT_RESTORED');
const nurse = s.users.find((y) => y.username === 'ckpt_nurse').id;
const login = await call('GET', `/admin/users/${userId}`, { token: ta });
const out = { status: x.status, restoreId: x.id, warningCodes: (x.warnings ?? []).map((y) => y.code), message: w?.message, namesDeletedUser: !!w?.detail?.userIds?.includes(userId), userIdCount: w?.detail?.userIds?.length ?? 0, controlNamed: !!w?.detail?.userIds?.includes(nurse), userStillDeleted: login.status === 404 };
out.pass = out.namesDeletedUser && out.userIdCount === 1 && !out.controlNamed && out.userStillDeleted && /^COMPLETED/.test(x.status);
save({ warningRestoreId: x.id }); result('06-deleted-user-warning', out); console.log(JSON.stringify(out, null, 1));
