import { call, unwrap } from '../../TASK-1118-ArcaAI-UAT-Tenant-E2E/scripts/lib.mjs';
import { taToken } from '../../TASK-1118-ArcaAI-UAT-Tenant-E2E/scripts/ta.mjs';
const token = await taToken();
const wl = unwrap(await call('GET', '/admin/workflow-definitions?limit=100', { token }));
for (const w of Array.isArray(wl) ? wl : wl.items) {
  const d = unwrap(await call('GET', `/admin/workflow-definitions/${w.id}`, { token }));
  if (d.status !== 'PUBLISHED' || !d.isActive) continue;
  const s = JSON.stringify(d.compiledConfig);
  const m = [...s.matchAll(/"cadence":"onEnd"[^}]*\}[^}]*"agentRef":\{[^}]*\}|"agentRef":\{"slug":"([^"]+)"(?:,"versionNumber":(\d+))?\}[^]{0,200}?"cadence":"onEnd"/g)].map((x) => x[0].slice(-90));
  console.log(d.slug, 'v' + d.versionNumber, m[0] ?? '-');
}
