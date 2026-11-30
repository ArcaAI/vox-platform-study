// Activities 2.5–2.7 (+ the scribe agent of 2.8): create, publish and activate the UAT agents as the tenant admin.
// Idempotent: an existing slug is reported, not recreated. Usage: node 05-create-agents.mjs [pre|summary|ner|asr|all]
import fs from 'node:fs';
import { call, unwrap, saveResult } from './lib.mjs';
import { taToken } from './ta.mjs';
import { DEPTS } from './depts.mjs';

const MODEL = {
  gemma: '80000000-0000-0000-0007-000000000004', // lms-gemma-4-e2b-it-qat — the only text model loaded in LM Studio
  ner: '80000000-0000-0000-0007-000000000010', // medical-ner
  asrMlEn: '80000000-0000-0000-0001-000000000018', // arcaai-whisper-large-ml-en-gguf (AVAILABLE)
  asrEnMed: '80000000-0000-0000-0001-000000000024', // whisper-large-en-medical-…-gguf-q8_0 (AVAILABLE)
};
const ctx = (names) => Object.fromEntries(names.map((n) => [n, { path: `trigger.context.${n}` }]));
const PRE_VARS = ['current_department', 'visit_type', 'safe_age', 'safe_dob', 'safe_gender', 'safe_vitals', 'formatted_test_results', 'formatted_previous_visits', 'language_name'];
const SUM_VARS = ['current_department', 'visit_type', 'safe_age', 'safe_dob', 'safe_gender', 'safe_vitals', 'pre_summary_text', 'prior_visit_summary'];
const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
// Variables bind only on a template-bound instruction, so each abstractor points at its own approved PromptTemplate.
const TPL = JSON.parse(read('./data/prompt-template-ids.json'));
const TPL_VERSION = JSON.parse(fs.existsSync(new URL('./data/prompt-template-versions.json', import.meta.url)) ? read('./data/prompt-template-versions.json') : '{}');
const bind = (key) => ({ promptTemplateId: TPL[key], promptVersionNumber: TPL_VERSION[key] ?? 1 });
const VISITS = [
  ['new_visit', 'new-visit', 'New / Referral'],
  ['revisit', 'revisit', 'Follow-up'],
];

function preSummaryAgent([code, name]) {
  const c = code.toLowerCase();
  return {
    slug: `uat-${c}-pre-summary`,
    name: `${name} – Pre-summary Abstractor`,
    description: `Abstracts 1..N prior case notes into the ${name} pre-summary (dated, provenance-tagged). ALaaSv3 "Generate pre-summary" button. TASK-1118.`,
    task: 'TEXT_GENERATION',
    modelId: MODEL.gemma,
    instruction: { ...bind(`pre:${c}`), variables: ctx(PRE_VARS) },
    parameters: { generation: { maxTokens: 12288, temperature: 0, reasoning: { enabled: false } }, responseFormat: 'text' },
    tags: ['capability:pre-summary', `department:${c}`, 'tenant:arcaai-uat'],
  };
}

function summaryAgent([code, name], [file, visit, label]) {
  const c = code.toLowerCase();
  const tpl = JSON.parse(read(`./data/doc-templates/${c}_${file}.json`));
  return {
    slug: `uat-${c}-summary-${visit}`,
    name: `${name} – Summary Abstractor (${label})`,
    description: `Writes the ${name} ${label} note from 1..N encounter transcripts + pre-summary, following ALaaSDocs ${tpl.description?.match(/\S+\.md/)?.[0] ?? 'template'}. TASK-1118.`,
    task: 'TEXT_GENERATION',
    modelId: MODEL.gemma,
    instruction: { ...bind(`sum:${c}:${file}`), variables: ctx(SUM_VARS), documentTemplate: { slug: tpl.slug } },
    parameters: { generation: { maxTokens: 8192, temperature: 0, reasoning: { enabled: false } }, responseFormat: 'text' },
    tags: ['capability:summarization', `department:${c}`, `visit:${visit}`, 'tenant:arcaai-uat'],
  };
}

const NER = {
  slug: 'uat-medical-ner',
  name: 'Medical NER – Clinical Entities',
  description: 'Detects medical named entities (problems, drugs, doses, tests, anatomy) in live transcript turns for the consultation workflows. TASK-1118.',
  task: 'NAMED_ENTITY_RECOGNITION',
  modelId: MODEL.ner,
  // threshold / aggregation are platform-managed (model defaults) — a tenant agent omits them.
  tags: ['capability:ner', 'tenant:arcaai-uat'],
};

async function asrAgent(token) {
  // Parameters copied from the tenant's cloned realtime-transcription agent; the fallback chain is changed
  // to a model that is actually present on the cluster (the seed's fallbacks are MISSING there).
  return {
    slug: 'uat-realtime-scribe',
    name: 'Realtime Scribe – Malayalam/English',
    description: 'Realtime doctor–patient transcription (ml-en code-switching) for the consultation workflows. Fallback: English medical Whisper. TASK-1118.',
    task: 'SPEECH_TO_TEXT',
    modelId: MODEL.asrMlEn,
    fallbacks: [{ modelId: MODEL.asrEnMed, enabled: true }],
    // audioFrontEnd.* is platform-managed; only the tenant-tunable decoding + fallback policy is sent.
    // Every SPEECH_TO_TEXT parameter (decoding incl. languageMode, fallback, audioFrontEnd) is platform-managed: omitted.
    tags: ['capability:scribe', 'tenant:arcaai-uat'],
  };
}

const which = process.argv[2] ?? 'all';
const token = await taToken();
const existing = unwrap(await call('GET', '/admin/agents?limit=200', { token }));
const bySlug = Object.fromEntries((Array.isArray(existing) ? existing : existing.items).map((a) => [a.slug, a]));
const specs = [];
if (which === 'pre' || which === 'all') specs.push(...DEPTS.map(preSummaryAgent));
if (which === 'summary' || which === 'all') for (const d of DEPTS) for (const v of VISITS) specs.push(summaryAgent(d, v));
if (which === 'ner' || which === 'all') specs.push(NER);
if (which === 'asr' || which === 'all') specs.push(await asrAgent(token));

const rows = [];
for (const spec of specs) {
  if (bySlug[spec.slug]) { rows.push({ slug: spec.slug, action: 'exists', id: bySlug[spec.slug].id }); continue; }
  const c = await call('POST', '/admin/agents', { token, body: spec });
  if (c.status >= 300) { rows.push({ slug: spec.slug, action: 'create', status: c.status, err: JSON.stringify(c.body?.subErrors ?? c.body?.details ?? c.body?.message).slice(0, 300) }); continue; }
  const id = unwrap(c).id;
  const p = await call('POST', `/admin/agents/${id}/publish`, { token, body: { activate: true } });
  rows.push({ slug: spec.slug, action: 'create+publish', id, create: c.status, publish: p.status, ms: c.ms + p.ms, promptChars: spec.instruction?.systemPrompt?.length, err: p.status >= 300 ? JSON.stringify(p.body?.message ?? p.body).slice(0, 300) : undefined });
}
console.table(rows.map(({ slug, action, create, publish, status, promptChars, err }) => ({ slug, action, create: create ?? status, publish, promptChars, err })));
saveResult(`05-agents-${which}.json`, rows);
