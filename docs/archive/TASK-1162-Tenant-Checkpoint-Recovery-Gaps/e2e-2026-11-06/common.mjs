// TASK-1162 cluster e2e helpers. Credentials and generated secrets live only in the gitignored .e2e-tools folder.
import fs from 'node:fs';
import path from 'node:path';
export const REPO = '/Users/taphuynh/Desktop/igglo/ARCAAI/hope-v2';
export const HERE = path.dirname(new URL(import.meta.url).pathname);
export const API = 'https://api-dev.taphuynh.dev/api/v1';
export const UAT = `${REPO}/docs/implementation/TASK-1118-ArcaAI-UAT-Tenant-E2E`;
const STATE = `${REPO}/.e2e-tools/.session/ckpt-e2e.json`;
export const state = () => (fs.existsSync(STATE) ? JSON.parse(fs.readFileSync(STATE, 'utf8')) : {});
export const save = (patch) => { const s = { ...state(), ...patch }; fs.writeFileSync(STATE, JSON.stringify(s, null, 2), { mode: 0o600 }); return s; };
export const result = (name, data) => fs.writeFileSync(`${HERE}/results/${name}.json`, JSON.stringify(data, null, 2));
const admin = () => Object.fromEntries(fs.readFileSync(`${REPO}/.e2e-tools/cluster-admin.env`, 'utf8').trim().split('\n').map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1)]; }));
export const adminPassword = () => admin().HOPE_PASS;
export async function call(method, url, { token, tenant, body, headers = {}, timeoutMs = 300_000 } = {}) {
  const h = { Accept: 'application/json', ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  if (tenant) h['X-Tenant-Id'] = tenant;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  const t0 = performance.now();
  const res = await fetch(url.startsWith('http') ? url : `${API}${url}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
  const text = await res.text();
  let parsed = text; try { parsed = text ? JSON.parse(text) : null; } catch {}
  return { status: res.status, ms: Math.round(performance.now() - t0), headers: Object.fromEntries(res.headers), body: parsed };
}
export const unwrap = (r) => r.body?.data ?? r.body;
export const items = (r) => { const d = unwrap(r); return Array.isArray(d) ? d : d?.items ?? d?.data ?? []; };
export const brief = (r) => JSON.stringify(r.body?.subErrors ?? r.body?.findings ?? r.body?.details ?? r.body?.message ?? r.body).slice(0, 400);
// Logins are throttled, so tokens are cached for 10 minutes and a 429 waits and retries.
async function login(cacheKey, body) {
  const c = state()[cacheKey];
  if (c && Date.now() - c.at < 10 * 60_000) return c.token;
  for (let i = 0; i < 8; i += 1) {
    const r = await call('POST', '/auth/login', { body });
    if (r.status === 429) { await new Promise((ok) => setTimeout(ok, 30_000)); continue; }
    if (r.status !== 200) throw new Error(`login ${r.status} ${brief(r)}`);
    const b = unwrap(r); const token = b.token ?? b.accessToken;
    save({ [cacheKey]: { token, at: Date.now() } });
    return token;
  }
  throw new Error('login still throttled');
}
export const superToken = () => { const a = admin(); return login('superSession', { username: a.HOPE_USER, password: a.HOPE_PASS }); };
export const tenantAdminToken = () => { const s = state(); return login('tenantAdminSession', { username: s.tenantAdmin.username, password: s.tenantAdmin.password, tenantKey: s.tenantKey }); };
