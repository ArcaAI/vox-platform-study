// TASK-1118 owner decision F-44: publish a new version of each department workflow without n_presummary, so
// nothing generates a pre-summary when recording starts. The earlier version stays; `--rollback` reactivates it.
// Usage: node 08c-remove-recording-start-presummary.mjs GEN[,HEME...] | all [--rollback]
import { call, unwrap, saveResult } from './lib.mjs';
import { taToken } from './ta.mjs';
import { DEPTS } from './depts.mjs';

const arg = process.argv[2] ?? '';
const rollback = process.argv.includes('--rollback');
const codes = arg === 'all' ? DEPTS.map(([c]) => c) : arg.split(',').filter(Boolean);
const token = await taToken();
const list = unwrap(await call('GET', '/admin/workflow-definitions/lineages?limit=200', { token }));
const lineages = Array.isArray(list) ? list : (list.items ?? list.data ?? []);
const rows = [];
for (const code of codes) {
  const slug = `uat-${code.toLowerCase()}-consultation`;
  const lin = lineages.find((l) => l.slug === slug);
  const activeId = lin?.activeVersion?.id ?? lin?.active?.id ?? lin?.activeVersionId ?? lin?.id;
  const row = { slug, activeId, lineageKeys: lin ? Object.keys(lin).join(',') : null };
  rows.push(row);
  const cur = await call('GET', `/admin/workflow-definitions/${activeId}`, { token });
  const def = unwrap(cur);
  row.activeVersion = def?.versionNumber; row.activeStatus = def?.status;
  if (rollback) {
    const vs = unwrap(await call('GET', `/admin/workflow-definitions/${activeId}/versions`, { token }));
    const v1 = (Array.isArray(vs) ? vs : vs.items).find((v) => v.versionNumber === 1);
    const a = await call('POST', `/admin/workflow-definitions/${v1.id}/activate`, { token, body: {} });
    row.rollback = a.status; continue;
  }
  if (!def?.graph?.nodes?.some((n) => n.id === 'n_presummary')) { row.skipped = 'already removed'; continue; }
  const dr = await call('POST', `/admin/workflow-definitions/${activeId}/draft`, { token, body: {} });
  row.draftStatus = dr.status;
  const draft = unwrap(dr);
  if (dr.status >= 300) { row.err = JSON.stringify(dr.body).slice(0, 300); continue; }
  const graph = { ...draft.graph, nodes: draft.graph.nodes.filter((n) => n.id !== 'n_presummary'), edges: draft.graph.edges.filter((e) => e.from !== 'n_presummary' && e.to !== 'n_presummary') };
  const description = (draft.description ?? '').replace('scribe ∥ NER ∥ pre-summary →', 'scribe ∥ NER →');
  const version = draft.version ?? draft.rowVersion ?? 1;
  const up = await call('PATCH', `/admin/workflow-definitions/${draft.id}`, { token, headers: { 'If-Match': `"${version}"` }, body: { graph, description, expectedVersion: version } });
  row.patch = up.status; if (up.status >= 300) { row.err = JSON.stringify(up.body).slice(0, 400); continue; }
  const v = await call('POST', `/admin/workflow-definitions/${draft.id}/validate`, { token, body: {} });
  const vb = unwrap(v); const errs = (vb?.findings ?? vb?.validationReport?.findings ?? []).filter((f) => (f.severity ?? 'ERROR') === 'ERROR');
  row.validate = v.status; row.validateErrors = errs.length; if (errs.length) { row.err = JSON.stringify(errs).slice(0, 500); continue; }
  const p = await call('POST', `/admin/workflow-definitions/${draft.id}/publish`, { token, body: { activate: true } });
  row.publish = p.status; if (p.status >= 300) { row.err = JSON.stringify(p.body?.findings ?? p.body).slice(0, 500); continue; }
  const after = unwrap(await call('GET', `/admin/workflow-definitions/${draft.id}`, { token }));
  Object.assign(row, { newId: draft.id, newVersion: after?.versionNumber, newStatus: after?.status, nodes: after?.graph?.nodes?.length, hasPresummary: after?.graph?.nodes?.some((n) => n.id === 'n_presummary') });
}
console.log(JSON.stringify(rows, null, 0).slice(0, 1800));
saveResult(`08c-remove-presummary-${Date.now()}.json`, rows);
