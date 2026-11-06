import { login, call, unwrap, saveResult } from './lib.mjs';
const { token } = await login('super', process.env.HOPE_USER ?? 'super_admin', process.env.HOPE_PASS ?? 'password123');
for (const p of ['/admin/ai-models/catalogue', '/admin/ai-models?limit=200']) {
  const r = await call('GET', p, { token, tenant: '00000000-0000-0000-0000-000000000000' });
  const d = unwrap(r);
  const items = Array.isArray(d) ? d : d?.items ?? d?.data ?? d?.models ?? [];
  console.log(p, r.status, r.ms + 'ms', 'items=' + items.length);
  saveResult(`00-models${p.includes('catalogue') ? '-catalogue' : ''}.json`, d);
  for (const m of items) console.log(' ', [m.slug, m.taskType, m.provider, m.servedBy, m.resourceStatus, m.availability, m.memorySizeMb].join(' | '));
}
