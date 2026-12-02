// TASK-1118 part 3.4 — read-only tenant API key for ALaaSv3 `vox-codegen` catalogue mode (owner-approved 2026-11-02).
// The key is written to .session/ (gitignored) only and is never printed. It is NOT put in the broker .env:
// the broker reads HOPE_API_KEY at runtime (src/hope/hope.service.ts) and must keep using the service account.
import fs from 'node:fs';
import { call, unwrap, saveResult } from './lib.mjs';
import { taToken } from './ta.mjs';

const SCOPES = ['tenant:context-schema:read', 'agent:definition:read', 'workflow:definition:read'];

const token = await taToken();
const r = await call('POST', '/admin/api-keys', {
  token,
  body: { keyName: 'ALaaSv3 codegen (UAT, read-only)', description: 'vox-codegen catalogue mode for ALaaSv3 — TASK-1118', scopes: SCOPES },
});
const body = unwrap(r) ?? {};
const key = body.rawKey ?? body.key ?? body.apiKey ?? body.plaintextKey ?? body.secret;
const redacted = JSON.parse(JSON.stringify(body, (k, v) => (typeof v === 'string' && v === key ? '***' : v)));
console.log('create', r.status, JSON.stringify(redacted).slice(0, 600));
saveResult('11-codegen-api-key.json', { status: r.status, body: redacted });
if (r.status >= 300 || !key) process.exit(1);

fs.writeFileSync(new URL('./.session/alaas-codegen-key.json', import.meta.url), JSON.stringify({ id: body.id, key, at: new Date().toISOString() }), { mode: 0o600 });
console.log('key stored in .session/alaas-codegen-key.json (not printed)');
