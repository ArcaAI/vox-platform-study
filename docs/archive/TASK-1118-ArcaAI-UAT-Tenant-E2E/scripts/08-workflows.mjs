// Activity 2.8 — one consultation workflow per department, assigned at DEPARTMENT scope.
// Orchestration (all realtime lanes run in parallel off the trigger):
//   scribe (uat-realtime-scribe, per turn, core → onError fail)
//     └─ NER (uat-medical-ner, per turn, degrade) ─┐
//   transcript data node (api runs that carry text) ┘─► visit-type condition ─► summary abstractor new|revisit (per turn, degrade)
//   summaries ─► casenote-finalization (durable, onEnd) ─► clinician review ─► output {case_note}
// No pre-summary node (owner decision F-44): only the ALaaS Generate button makes one.
// Differences from the ArcaAI reference: in-cluster Whisper scribe (not the cloud Sarvam model), department-specific
// pre-summary, ALaaSv3 context schema, ALaaSDocs document templates.
import fs from 'node:fs';
import { call, unwrap, saveResult } from './lib.mjs';
import { taToken } from './ta.mjs';
import { DEPTS } from './depts.mjs';

const SCHEMA_ID = '01a19880-431c-7389-913f-d017f2c738e6';
const ref = JSON.parse(fs.readFileSync(new URL('../results/08-reference-arcaai-surg-workflow.json', import.meta.url)));
const refNode = (id) => structuredClone(ref.graph.nodes.find((n) => n.id === id));

function graph(code) {
  const c = code.toLowerCase();
  const agent = (id, slug, execution, onError, extra = {}) => ({ id, type: 'core.agent', config: { agentRef: { slug }, execution, onError, ...extra } });
  const RT = (cadence) => ({ lane: 'realtime', cadence });
  const nodes = [
    { id: 'n_trigger', type: 'core.trigger', config: { kinds: ['consultation', 'api'], contextSchema: { contextSchemaId: SCHEMA_ID } } },
    agent('n_scribe', 'uat-realtime-scribe', RT('perTurn'), 'fail'),
    { id: 'n_transcript', type: 'core.data', config: { mappings: [{ from: 'in.transcript.text', to: 'text' }] } },
    agent('n_ner', 'uat-medical-ner', RT('perTurn'), 'degrade'),
    { id: 'n_visit', type: 'core.condition', config: { branches: [
      { key: 'new_visit', when: "trigger.context.visit_type == 'new-visit'", label: 'New / referral visit' },
      { key: 'revisit', when: "trigger.context.visit_type == 'revisit'", label: 'Follow-up visit' },
    ] } },
    agent('n_summary_new', `uat-${c}-summary-new-visit`, RT('perTurn'), 'degrade', { documentTemplateSlug: `uat_${c}_new_visit` }),
    agent('n_summary_revisit', `uat-${c}-summary-revisit`, RT('perTurn'), 'degrade', { documentTemplateSlug: `uat_${c}_revisit` }),
    refNode('n_finalize'),
    refNode('n_review'),
    refNode('n_output'),
  ];
  const e = (from, fromPort, to, toPort) => ({ id: `e_${from}_${fromPort}_${to}_${toPort}`, from, fromPort, to, toPort });
  const edges = [
    e('n_trigger', 'next', 'n_scribe', 'after'),
    e('n_scribe', 'transcript', 'n_ner', 'in'),
    e('n_trigger', 'out', 'n_transcript', 'in'), e('n_transcript', 'text', 'n_ner', 'in'),
    e('n_ner', 'out', 'n_visit', 'in'),
    e('n_visit', 'new_visit', 'n_summary_new', 'after'), e('n_visit', 'revisit', 'n_summary_revisit', 'after'), e('n_visit', 'else', 'n_summary_new', 'after'),
    e('n_trigger', 'out', 'n_summary_new', 'context'), e('n_trigger', 'out', 'n_summary_revisit', 'context'),
    e('n_ner', 'out', 'n_summary_new', 'in'), e('n_ner', 'out', 'n_summary_revisit', 'in'),
    e('n_summary_new', 'out', 'n_finalize', 'in'), e('n_summary_revisit', 'out', 'n_finalize', 'in'),
    e('n_finalize', 'out', 'n_review', 'in'), e('n_finalize', 'data', 'n_output', 'in'), e('n_review', 'next', 'n_output', 'after'),
  ];
  // layout so the canvas is readable in Workflow Studio
  const pos = { n_trigger: [0, 200], n_scribe: [260, 200], n_transcript: [260, 340], n_ner: [520, 260], n_visit: [760, 260], n_summary_new: [1000, 180], n_summary_revisit: [1000, 340], n_finalize: [1260, 200], n_review: [1500, 200], n_output: [1740, 200] };
  for (const n of nodes) n.position = { x: pos[n.id][0], y: pos[n.id][1] };
  return { version: 1, nodes, edges };
}

const only = process.argv[2]?.split(',');
const token = await taToken();
const depts = unwrap(await call('GET', '/admin/departments?limit=100', { token }));
const deptId = Object.fromEntries((Array.isArray(depts) ? depts : depts.items).map((d) => [d.code, d.id]));
const existing = unwrap(await call('GET', '/admin/workflow-definitions?limit=200', { token }));
const bySlug = Object.fromEntries((Array.isArray(existing) ? existing : existing.items).map((w) => [w.slug, w]));
const rows = [];
for (const [code, name] of DEPTS.filter(([c]) => !only || only.includes(c))) {
  const slug = `uat-${code.toLowerCase()}-consultation`;
  let id = bySlug[slug]?.id; let create = 'exists';
  if (!id) {
    const r = await call('POST', '/admin/workflow-definitions', { token, body: { slug, name: `${name} Consultation (ALaaSv3)`, description: `Realtime consultation for ${name}: scribe ∥ NER → visit-type summary abstractor → finalize → clinician review. TASK-1118.`, paletteKey: 'core', graph: graph(code) } });
    if (r.status >= 300) { rows.push({ slug, create: r.status, err: JSON.stringify(r.body?.findings ?? r.body?.subErrors ?? r.body?.message).slice(0, 300) }); continue; }
    id = unwrap(r).id; create = r.status;
  }
  const v = await call('POST', `/admin/workflow-definitions/${id}/validate`, { token, body: {} });
  const vb = unwrap(v);
  const errs = (vb?.findings ?? vb?.validationReport?.findings ?? vb?.problems ?? []).filter((f) => (f.severity ?? 'ERROR') === 'ERROR');
  const p = await call('POST', `/admin/workflow-definitions/${id}/publish`, { token, body: { activate: true } });
  let assign = 'skipped';
  if (p.status < 300) {
    const a = await call('POST', '/admin/workflow-assignments', { token, body: { scope: 'DEPARTMENT', scopeId: deptId[code], paletteKey: 'core', workflowDefinitionSlug: slug, reason: 'TASK-1118 department routing' } });
    assign = a.status >= 300 ? `${a.status} ${JSON.stringify(a.body?.message).slice(0, 120)}` : a.status;
  }
  rows.push({ slug, id, create, validate: v.status, validateErrors: errs.length, publish: p.status, assign, err: p.status >= 300 ? JSON.stringify(p.body?.findings?.map((f) => f.message) ?? p.body?.message).slice(0, 300) : errs.length ? JSON.stringify(errs.map((f) => f.message)).slice(0, 300) : undefined });
}
console.table(rows);
saveResult(`08-workflows-${Date.now()}.json`, rows);
