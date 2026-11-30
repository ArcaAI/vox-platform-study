// TASK-1183 live proof, step 1 (ArcaAI UAT tenant only; owner-approved 2026-11-20, option b).
// Creates TWO throw-away note agents (clones of casenote-finalization) and TWO throw-away workflows
// (clones of the active uat-gen-consultation) that finalize with them, routed from two otherwise unused departments:
//   -on  : parameters.note { factLedger: 'on',  citations: 'on'  }  → department RAD
//   -off : parameters.note { factLedger: 'off', citations: 'off' }  → department LAB
// Nothing existing is edited. Ids are written to ../evidence/setup.json so teardown.mjs can remove them.
import fs from 'node:fs';
import path from 'node:path';
import { call, unwrap } from '../../TASK-1118-ArcaAI-UAT-Tenant-E2E/scripts/lib.mjs';
import { taToken } from '../../TASK-1118-ArcaAI-UAT-Tenant-E2E/scripts/ta.mjs';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const OUT = path.join(HERE, '..', 'evidence', 'setup.json');
const token = await taToken();
const rec = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : {};
const save = () => (fs.mkdirSync(path.dirname(OUT), { recursive: true }), fs.writeFileSync(OUT, JSON.stringify(rec, null, 2)));
const must = (r, what) => {
  if (r.status >= 300) throw new Error(`${what} → ${r.status} ${JSON.stringify(r.body).slice(0, 700)}`);
  return unwrap(r);
};
const SRC_WF = '01a19b3f-cd0b-7ba7-a006-a94771fa2cf0'; // uat-gen-consultation v3 (active)
const depts = unwrap(await call('GET', '/admin/departments?limit=100', { token }));
const deptId = Object.fromEntries((Array.isArray(depts) ? depts : depts.items).map((d) => [d.code, d.id]));
const ARMS = [
  { arm: 'on', note: { factLedger: 'on', citations: 'on' }, dept: 'RAD' },
  { arm: 'off', note: { factLedger: 'off', citations: 'off' }, dept: 'LAB' },
];

for (const { arm, note, dept } of ARMS) {
  const r = (rec[arm] ??= {});
  const agentSlug = `casenote-finalization-t1183-${arm}`;
  const wfSlug = `uat-gen-t1183-${arm}`;
  if (!r.agentId) {
    const c = must(await call('POST', '/admin/agents/casenote-finalization/clone', { token, body: { newSlug: agentSlug, name: `TASK-1183 proof (${arm}) — delete me`, description: 'Throw-away clone for the #104 live proof.' } }), `clone agent ${arm}`);
    r.agentId = c.id; r.agentSlug = agentSlug; save();
  }
  const g = await call('GET', `/admin/agents/${r.agentId}`, { token });
  const a = unwrap(g);
  if (a.status !== 'PUBLISHED') {
    const u = await call('PATCH', `/admin/agents/${r.agentId}`, { token, headers: { 'If-Match': g.headers.etag }, body: { parameters: { ...(a.parameters ?? {}), note } } });
    must(u, `patch agent ${arm}`);
    const v = await call('POST', `/admin/agents/${r.agentId}/validate`, { token, body: {} });
    r.agentValidate = { status: v.status, body: v.status >= 300 ? v.body : undefined };
    const p = must(await call('POST', `/admin/agents/${r.agentId}/publish`, { token, body: { activate: true } }), `publish agent ${arm}`);
    r.agentPublished = { status: p.status, versionNumber: p.versionNumber, parameters: p.parameters }; save();
  }
  if (!r.workflowId) {
    const w = must(await call('POST', `/admin/workflow-definitions/${SRC_WF}/clone`, { token, body: { targetSlug: wfSlug, name: `TASK-1183 proof (${arm}) — delete me`, description: 'Throw-away clone for the #104 live proof.' } }), `clone workflow ${arm}`);
    r.workflowId = w.id; r.workflowSlug = wfSlug; save();
  }
  const wg = await call('GET', `/admin/workflow-definitions/${r.workflowId}`, { token });
  const wd = unwrap(wg);
  if (wd.status !== 'PUBLISHED') {
    const graph = structuredClone(wd.graph);
    const n = graph.nodes.find((x) => x.id === 'n_finalize');
    n.config = { ...n.config, agentRef: { slug: agentSlug } };
    must(await call('PATCH', `/admin/workflow-definitions/${r.workflowId}`, { token, headers: { 'If-Match': wg.headers.etag }, body: { graph } }), `patch workflow ${arm}`);
    const v = await call('POST', `/admin/workflow-definitions/${r.workflowId}/validate`, { token, body: {} });
    r.workflowValidate = { status: v.status };
    const p = must(await call('POST', `/admin/workflow-definitions/${r.workflowId}/publish`, { token, body: { activate: true } }), `publish workflow ${arm}`);
    r.workflowPublished = { status: p.status, finalizer: JSON.stringify(p.compiledConfig ?? {}).match(/"agentRef":\{"slug":"casenote-finalization-t1183-[^}]*\}/)?.[0] }; save();
  }
  if (!r.assignmentId) {
    const as = must(await call('POST', '/admin/workflow-assignments', { token, body: { scope: 'DEPARTMENT', scopeId: deptId[dept], paletteKey: 'core', workflowDefinitionSlug: wfSlug, reason: 'TASK-1183 live proof (temporary)' } }), `assign ${arm}`);
    r.assignmentId = as.id; r.dept = dept; r.deptId = deptId[dept]; save();
  }
  console.log(arm, JSON.stringify(r));
}
