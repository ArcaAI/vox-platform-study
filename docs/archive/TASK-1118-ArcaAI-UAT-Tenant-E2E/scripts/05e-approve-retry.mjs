// Approve-only retry (no content change) — measures whether the medical-scope screening is deterministic.
import fs from 'node:fs';
import { call, saveResult } from './lib.mjs';
import { taToken } from './ta.mjs';
const ids = JSON.parse(fs.readFileSync(new URL('./data/prompt-template-ids.json', import.meta.url)));
const token = await taToken();
const one = async (k) => {
  const g = await call('GET', `/admin/prompt-templates/${ids[k]}`, { token });
  const a = await call('POST', `/admin/prompt-templates/${ids[k]}/approve`, { token, headers: { 'If-Match': g.headers.etag }, body: { reason: 'TASK-1118 retry (unchanged content)' } });
  return { key: k, approve: a.status, sec: +(a.ms / 1000).toFixed(1), findings: (a.body?.findings ?? []).filter((f) => f.code === 'PROMPT_SCREENING_UNSAFE').map((f) => (f.regions ?? []).join('|')).join(' ; ') || undefined };
};
const keys = process.argv.slice(2);
const rows = [];
for (let i = 0; i < keys.length; i += 4) rows.push(...(await Promise.all(keys.slice(i, i + 4).map(one))));
console.table(rows);
saveResult(`05-screening-approve-retry-${Date.now()}.json`, rows);
