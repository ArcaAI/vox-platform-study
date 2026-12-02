// TASK-1183 read-only discovery: which agent is the note-writing (onEnd core.agent) node of the UAT GEN workflow?
import { call, unwrap } from '../../TASK-1118-ArcaAI-UAT-Tenant-E2E/scripts/lib.mjs';
import { taToken } from '../../TASK-1118-ArcaAI-UAT-Tenant-E2E/scripts/ta.mjs';
const token = await taToken();
const wl = unwrap(await call('GET', '/admin/workflow-definitions?limit=100', { token }));
const items = Array.isArray(wl) ? wl : wl.items;
for (const w of items.filter((x) => /uat-gen/.test(x.slug ?? ''))) {
  const d = unwrap(await call('GET', `/admin/workflow-definitions/${w.id}`, { token }));
  const agents = JSON.stringify(d).match(/"(?:agentSlug|slug)":"[^"]+"/g);
  console.log(w.slug, w.id, d.status, d.isActive, d.version, [...new Set(agents ?? [])].join(' '));
  console.log(Object.keys(d).join(','));
}
