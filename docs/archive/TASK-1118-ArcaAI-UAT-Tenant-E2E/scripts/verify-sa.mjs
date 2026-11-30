// Exercise the ALaaSv3 service account: token exchange, granted scopes, refused scopes.
import { call, unwrap, saveResult } from './lib.mjs';
import fs from 'node:fs';
const cred = JSON.parse(fs.readFileSync(new URL('./.session/alaas-sa.cred.json', import.meta.url)));
export async function saToken() {
  const r = await call('POST', '/auth/service-token', { body: { clientId: cred.clientId, clientSecret: cred.clientSecret } });
  if (r.status !== 200) throw new Error(`token ${r.status} ${JSON.stringify(r.body)}`);
  return { token: unwrap(r).accessToken, ex: r };
}
if (import.meta.url === `file://${process.argv[1]}`) {
  const { token, ex } = await saToken();
  const b = unwrap(ex);
  const h = { 'X-Service-Account-Token': token };
  const rows = [{ case: 'token exchange', status: ex.status, ms: ex.ms, expiresIn: b.expiresIn, scopes: b.scopes?.length }];
  const probe = async (label, method, path, expect, body) => {
    const r = await call(method, path, { headers: h, body });
    rows.push({ case: label, method, path, status: r.status, expect, pass: expect.includes(r.status), ms: r.ms, msg: r.status >= 300 ? (r.body?.message ?? '').toString().slice(0, 120) : undefined });
  };
  await probe('granted: tenant context schema', 'GET', '/tenants/me/context-schema', [200, 404]);
  await probe('granted: list agents (agent:definition:read)', 'GET', '/agents', [200]);
  await probe('granted: list workflows (workflow:definition:read)', 'GET', '/workflows', [200]);
  await probe('granted: list users (admin:user:read)', 'GET', '/admin/users?limit=5', [200]);
  await probe('refused: departments admin (no svc:admin:department:manage)', 'GET', '/admin/departments', [403]);
  await probe('refused: create agent (no svc:admin:agent:manage)', 'POST', '/admin/agents', [403], { slug: 'x', name: 'x', task: 'TEXT_GENERATION', modelId: 'x' });
  await probe('refused: tenants admin (no svc:admin:tenant:read)', 'GET', '/admin/tenants', [403]);
  await probe('refused: service accounts (forbidServiceAccount)', 'GET', '/admin/service-accounts', [403]);
  console.table(rows);
  saveResult('02-service-account-probe.json', { at: new Date().toISOString(), grantedScopes: b.scopes, rows });
}
