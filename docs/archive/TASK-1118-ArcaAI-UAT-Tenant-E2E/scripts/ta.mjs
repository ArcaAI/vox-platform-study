// Tenant-admin session helper (JWT via /auth/login with tenantKey).
import { call, unwrap, saveSession, loadSession } from './lib.mjs';
import fs from 'node:fs';
export const T = '01a19875-be86-7b6d-a38a-0bba2d846d90';
export async function taToken() {
  const s = loadSession('tenant-admin');
  if (s && Date.now() - Date.parse(s.at) < 10 * 60_000) return s.token;
  const cred = JSON.parse(fs.readFileSync(new URL('./.session/tenant-admin.cred.json', import.meta.url)));
  const r = await call('POST', '/auth/login', { body: { username: cred.username, password: cred.password, tenantKey: 'arcaai-uat' } });
  if (r.status !== 200) throw new Error(`tenant-admin login ${r.status}`);
  const token = unwrap(r).token;
  saveSession('tenant-admin', { token, at: new Date().toISOString() });
  return token;
}
