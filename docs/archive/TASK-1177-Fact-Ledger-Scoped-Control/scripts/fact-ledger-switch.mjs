// TASK-1177 — read, or set, the platform default of `consultation.factLedger.enabled` on the cluster,
// and show every tenant's effective value and where it comes from.
//
// Usage: node fact-ledger-switch.mjs read
//        node fact-ledger-switch.mjs set <true|false>
// Platform admin = the seeded super admin (HOPE_USER / HOPE_PASS, as the TASK-1118 scripts take them).
// Writes ../evidence/switch-<mode>-<ts>.json.
import fs from 'node:fs';
import path from 'node:path';
import { call, unwrap } from '../../TASK-1118-ArcaAI-UAT-Tenant-E2E/scripts/lib.mjs';

const KEY = 'consultation.factLedger.enabled';
const HERE = path.dirname(new URL(import.meta.url).pathname);
const [mode, raw] = process.argv.slice(2);
if (!['read', 'set'].includes(mode) || (mode === 'set' && !['true', 'false'].includes(raw))) {
  throw new Error('usage: read | set <true|false>');
}

const login = await call('POST', '/auth/login', { body: { username: process.env.HOPE_USER, password: process.env.HOPE_PASS } });
if (login.status !== 200) throw new Error(`super admin login ${login.status}`);
const token = unwrap(login).accessToken ?? unwrap(login).token;

const out = { key: KEY, mode, at: new Date().toISOString() };

const tenants = await call('GET', '/admin/tenants?limit=200', { token });
const list = [unwrap(tenants)].flat().flatMap((x) => (Array.isArray(x?.items) ? x.items : Array.isArray(x) ? x : [x])).filter((t) => t?.id);

async function effective() {
  const rows = [];
  for (const t of list) {
    const r = await call('GET', `/admin/settings/registry/${KEY}?tenantId=${t.id}`, { token, tenant: t.id });
    const b = unwrap(r);
    rows.push({
      tenant: t.name ?? t.slug ?? t.id,
      id: t.id,
      status: r.status,
      value: b?.effective?.value ?? b?.value ?? b?.effectiveValue,
      source: b?.effective?.sourceScope ?? b?.sourceScope ?? b?.source,
    });
  }
  return rows;
}

const sys = await call('GET', `/admin/settings/registry/${KEY}?scope=system`, { token });
out.systemBefore = { status: sys.status, body: unwrap(sys) };
out.before = await effective();
console.table(out.before);

if (mode === 'set') {
  const value = raw === 'true';
  const current = unwrap(sys);
  const version = current?.version ?? current?.stored?.version ?? current?.system?.version;
  const put = await call('PUT', `/admin/settings/registry/${KEY}`, {
    token,
    headers: version ? { 'If-Match': `"${version}"` } : {},
    body: { scope: 'system', value, ...(version ? { expectedVersion: version } : {}) },
  });
  out.write = { status: put.status, body: unwrap(put) };
  console.log('PUT', put.status, JSON.stringify(unwrap(put)).slice(0, 300));
  if (put.status >= 300) throw new Error(`write ${put.status}`);
  await new Promise((r) => setTimeout(r, 3000));
  out.after = await effective();
  console.table(out.after);
}

fs.mkdirSync(path.join(HERE, '..', 'evidence'), { recursive: true });
fs.writeFileSync(path.join(HERE, '..', 'evidence', `switch-${mode}-${Date.now()}.json`), JSON.stringify(out, null, 2));
