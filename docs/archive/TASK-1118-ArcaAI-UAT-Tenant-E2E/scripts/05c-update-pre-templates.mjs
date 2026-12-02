// Re-version the pre-summary templates after the screening refusal (shortened department-focus lead), then approve.
import fs from 'node:fs';
import { call, unwrap, saveResult } from './lib.mjs';
import { taToken } from './ta.mjs';
const ids = JSON.parse(fs.readFileSync(new URL('./data/prompt-template-ids.json', import.meta.url)));
const keys = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(ids).filter((k) => k.startsWith('pre:'));
const token = await taToken();
const one = async (k) => {
  const file = k.startsWith('pre:') ? `pre-summary/${k.slice(4)}.md` : `summary/${k.split(':')[1]}_${k.split(':')[2]}.md`;
  const content = fs.readFileSync(new URL(`./data/prompts/${file}`, import.meta.url), 'utf8');
  let g = await call('GET', `/admin/prompt-templates/${ids[k]}`, { token });
  const ver = Number(String(g.headers.etag).replace(/\D/g, ''));
  const u = await call('PATCH', `/admin/prompt-templates/${ids[k]}`, { token, headers: { 'If-Match': g.headers.etag }, body: { content, expectedVersion: ver, changeReason: 'TASK-1118: screening fix / reference alignment' } });
  g = await call('GET', `/admin/prompt-templates/${ids[k]}`, { token });
  const a = await call('POST', `/admin/prompt-templates/${ids[k]}/approve`, { token, headers: { 'If-Match': g.headers.etag }, body: { reason: 'TASK-1118 UAT tenant setup' } });
  const b = unwrap(a);
  const vl = unwrap(await call('GET', `/admin/prompt-templates/${ids[k]}/versions`, { token }));
  const latest = Math.max(...(Array.isArray(vl) ? vl : vl.items ?? []).map((x) => x.versionNumber));
  if (a.status < 300) { const vf = new URL('./data/prompt-template-versions.json', import.meta.url); const m = JSON.parse(fs.readFileSync(vf)); m[k] = latest; fs.writeFileSync(vf, JSON.stringify(m, null, 1)); }
  return { key: k, patch: u.status, patchErr: u.status >= 300 ? JSON.stringify(u.body?.subErrors ?? u.body?.message).slice(0, 160) : undefined, approve: a.status, approveSec: +(a.ms / 1000).toFixed(1), status: b?.status, latestVersion: latest, findings: (a.body?.findings ?? []).map((f) => f.code + ':' + (f.regions ?? []).join('|')).join(' ; ') || undefined };
};
const rows = [];
for (let i = 0; i < keys.length; i += 4) rows.push(...(await Promise.all(keys.slice(i, i + 4).map(one))));
console.table(rows);
saveResult(`05-template-reversion-${Date.now()}.json`, rows);
