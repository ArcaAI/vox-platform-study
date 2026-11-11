// TASK-1177 AC-12 on the cluster — what a TENANT admin (ArcaAI UAT) may do with the switch:
// read it, NOT write the SYSTEM row, write and remove its own tenant row (which wins while present).
import fs from 'node:fs';
import path from 'node:path';
import { call, unwrap } from '../../TASK-1118-ArcaAI-UAT-Tenant-E2E/scripts/lib.mjs';
import { taToken, T } from '../../TASK-1118-ArcaAI-UAT-Tenant-E2E/scripts/ta.mjs';
const KEY = 'consultation.factLedger.enabled';
const token = await taToken();
const a = { token, tenant: T };
const out = [];
const step = async (label, method, url, body, extra = {}) => {
  const r = await call(method, url, { ...a, body, ...extra });
  const b = unwrap(r);
  out.push({ step: label, status: r.status, value: b?.value, sourceScope: b?.sourceScope, scope: b?.scope, version: b?.version, message: r.status >= 300 ? b?.message : undefined });
  return r;
};
await step('read (tenant admin)', 'GET', `/admin/settings/registry/${KEY}`);
await step('write SYSTEM row (must be refused)', 'PUT', `/admin/settings/registry/${KEY}`, { scope: 'system', value: false });
const w = await step('write own tenant row = false', 'PUT', `/admin/settings/registry/${KEY}`, { scope: 'tenant', value: false });
await step('read after tenant write', 'GET', `/admin/settings/registry/${KEY}`);
await step('remove own tenant row', 'DELETE', `/admin/settings/registry/${KEY}?scope=tenant`, undefined, w.status < 300 ? { headers: { 'If-Match': `"${unwrap(w)?.version}"` } } : {});
await step('read after removal', 'GET', `/admin/settings/registry/${KEY}`);
console.table(out);
const dir = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'evidence');
fs.writeFileSync(path.join(dir, `tenant-admin-scope-${Date.now()}.json`), JSON.stringify(out, null, 2));
