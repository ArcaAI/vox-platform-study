// TASK-1118 activity 2.8 — read each live consultation's governing department workflow, take it through the
// clinician review gate, and record its stages and timing. Usage: node 14-workflow-runs.mjs [--approve]
import fs from 'node:fs';
import path from 'node:path';
import { call, unwrap, saveResult, ROOT } from './lib.mjs';
import { saToken } from './verify-sa.mjs';

const approve = process.argv.includes('--approve');
const { token } = await saToken();
const h = { 'X-Service-Account-Token': token };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const base = path.join(ROOT, 'evidence', '13-ui-e2e');
const latest = {};
for (const dir of fs.readdirSync(base).sort()) {
  const reportPath = path.join(base, dir, 'report.json');
  if (!fs.existsSync(reportPath)) continue;
  const r = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  if (r.maxSeconds) continue;
  latest[r.dept] = { dir, encounters: [...(latest[r.dept]?.dir && r.encounters.every((e) => !e.note) ? latest[r.dept].encounters : []), ...r.encounters.filter((e) => e.note).map((e) => ({ ...e, dir }))] };
}
const nodeRow = (s, n) => ({ stage: s.stage_index, node: n.node_id, type: n.node_type, status: n.status, reason: (n.reason ?? '').slice(0, 160) });
const rows = [];
for (const [dept, { encounters }] of Object.entries(latest)) {
  for (const e of encounters) {
    const frames = fs.readFileSync(path.join(base, e.dir, `${e.label}.frames.jsonl`), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const id = frames.find((f) => f.consultationId)?.consultationId;
    const c = unwrap(await call('GET', `/consultations/${id}`, { headers: h }));
    const g = c?.metadata?.governingEngine ?? {};
    const slug = `uat-${dept.toLowerCase()}-consultation`;
    const row = { dept, encounter: e.label, consultationId: id, consultationStatus: c?.status, engine: g.engine, workflowTier: c?.metadata?.workflowTier, runId: g.workflowRunId, supersededRunId: g.supersededRunId };
    if (g.workflowRunId) {
      let run = unwrap(await call('GET', `/workflows/${slug}/runs/${g.workflowRunId}`, { headers: h }));
      row.statusBefore = run?.status;
      if (approve && !/COMPLETED|FAILED|CANCELLED/i.test(run?.status ?? '')) {
        const t0 = Date.now();
        const dec = await call('POST', `/workflows/${slug}/runs/${g.workflowRunId}/reviews/n_review/decide`, { headers: h, body: { decision: 'approved', comment: 'TASK-1118 automated UAT approval' } });
        row.decideStatus = dec.status; if (dec.status >= 300) row.decideError = JSON.stringify(dec.body).slice(0, 300);
        for (let i = 0; i < 24; i++) { await sleep(2500); run = unwrap(await call('GET', `/workflows/${slug}/runs/${g.workflowRunId}`, { headers: h })); if (/COMPLETED|FAILED|CANCELLED/i.test(run?.status ?? '')) break; }
        row.afterApprovalS = +((Date.now() - t0) / 1000).toFixed(1);
      }
      Object.assign(row, { slug, status: run?.status, startedAt: run?.startedAt, endedAt: run?.endedAt, nodeCount: run?.nodeCount, failedNodeCount: run?.failedNodeCount, degradedNodeCount: run?.degradedNodeCount, skippedNodeCount: run?.skippedNodeCount, nodes: (run?.stages ?? []).flatMap((s) => s.nodes.map((n) => nodeRow(s, n))) });
    }
    console.log(JSON.stringify({ ...row, nodes: row.nodes?.filter((n) => !['SUCCEEDED', 'SKIPPED'].includes(n.status)) }).slice(0, 520));
    rows.push(row);
  }
}
saveResult('14-workflow-runs.json', rows);
