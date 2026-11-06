// TASK-1118 — Pre-summary (2.5) and Summary (2.6) abstractor test matrix via the business-plane API.
// Prior notes / vitals / investigations are rendered with HOPE's OWN renderers, so a direct invocation
// receives byte-for-byte what the consultation path would hand the model.
//
// Usage: npx tsx 06-abstractor-tests.mts <pre|summary> [--depts GEN,NEPH] [--cases PS-1,PS-3] [--concurrency 4] [--tag run1]
import fs from 'node:fs';
import path from 'node:path';
import {
  formatClientVitalsForPrompt,
  formatPreviousVisitsForPrompt,
  formatTestResultsForPrompt,
} from '../../../../packages/applications/src/services/consultation/context/client-clinical-context.ts';
import { call, saveResult, sse, textStats, unwrap, ROOT } from './lib.mjs';
import { saToken } from './verify-sa.mjs';
import { DEPTS } from './depts.mjs';

type Note = { id: string; date?: string; department?: string; doctor?: string; title?: string; text: string };
type Data = {
  department_code: string; department_name: string; patient: { age: number | string; dob: string; gender: string; patient_name: string };
  vitals: Record<string, unknown>; investigations: { results: unknown[] }; previous_case_notes: Note[];
  encounters_new_visit: { id: string; transcript: string }[]; encounters_revisit: { id: string; transcript: string }[];
  ground_truth: Record<string, string[]>; adversarial_encounter?: string;
};

const args = process.argv.slice(2);
const mode = args[0] as 'pre' | 'summary';
const opt = (k: string) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const deptFilter = opt('--depts')?.split(',');
const caseFilter = opt('--cases')?.split(',');
const concurrency = Number(opt('--concurrency') ?? 4);
const tag = opt('--tag') ?? new Date().toISOString().replace(/[:.]/g, '-');
const load = (f: string): Data => JSON.parse(fs.readFileSync(path.join(ROOT, 'testdata', f), 'utf8'));

// ---------- scoring ----------
const STOP = new Set(['with', 'from', 'that', 'this', 'were', 'have', 'been', 'patient', 'since', 'daily', 'after', 'about', 'which', 'their', 'there', 'into']);
const tokens = (s: string) => (s.toLowerCase().match(/[a-z][a-z0-9-]{3,}|\d+(?:\.\d+)?/g) ?? []).filter((t) => !STOP.has(t));
function factHit(fact: string, out: string, threshold: number) {
  const ft = [...new Set(tokens(fact))];
  if (!ft.length) return false;
  const o = out.toLowerCase();
  const nums = ft.filter((t) => /^\d/.test(t));
  // every number in a fact must appear (a wrong dose is a miss), plus `threshold` of the words
  if (nums.some((n) => !new RegExp(`(^|[^0-9.])${n.replace('.', '\\.')}([^0-9]|$)`).test(o))) return false;
  const words = ft.filter((t) => !/^\d/.test(t));
  return words.length === 0 || words.filter((w) => o.includes(w)).length / words.length >= threshold;
}
function score(out: string, input: string, gt: { must: string[]; mustNot: string[] }, headings: string[]) {
  const supported = gt.must.filter((f) => factHit(f, input, 0.6)); // facts actually present in what we supplied
  const hits = supported.filter((f) => factHit(f, out, 0.6));
  const trapHits = gt.mustNot.filter((f) => factHit(f, out, 0.75));
  const inNums = new Set(input.match(/\d+(?:\.\d+)?/g) ?? []);
  const unsupportedNumbers = [...new Set((out.match(/\d+(?:\.\d+)?/g) ?? []).filter((n) => !inNums.has(n) && !/^(19|20)\d\d$/.test(n) && n.length > 1))];
  const o = out.toLowerCase();
  const headingsFound = headings.filter((h) => o.includes(h.toLowerCase().replace(/[:*]/g, '').trim()));
  return {
    recall: supported.length ? +(hits.length / supported.length).toFixed(3) : null,
    factsSupplied: supported.length, factsHit: hits.length, missed: supported.filter((f) => !hits.includes(f)),
    trapHits, unsupportedNumbers: unsupportedNumbers.slice(0, 25), unsupportedNumberCount: unsupportedNumbers.length,
    headingsExpected: headings.length, headingsFound: headingsFound.length, headingsMissing: headings.filter((h) => !headingsFound.includes(h)),
    nonAscii: /[ഀ-ൿ]/.test(out), // Malayalam script leaking into an English-only note
  };
}

// ---------- cases ----------
const PRE_HEADINGS = ['Allergies & Contraindications', 'Confirmed & Provisional Diagnoses', 'Family History', 'Investigations (Latest Dept Note)', 'Diagnostics & Trends', 'Plan of Care (Latest Dept Note)', 'Medications Prescribed (Latest Dept Note)'];
type Case = { id: string; dept: string; label: string; slug: string; variables: Record<string, string>; message: string; inputText: string; gt: { must: string[]; mustNot: string[] }; headings: string[]; meta: Record<string, unknown> };

function baseVars(d: Data, visit: string) {
  return {
    current_department: d.department_name, visit_type: visit, safe_age: String(d.patient.age), safe_dob: d.patient.dob, safe_gender: d.patient.gender,
    safe_vitals: formatClientVitalsForPrompt(d.vitals as never) ?? 'Not available', formatted_vitals: formatClientVitalsForPrompt(d.vitals as never) ?? 'Not available',
    formatted_test_results: formatTestResultsForPrompt(d.investigations as never), language_name: 'English',
  };
}

function preCases(code: string, d: Data): Case[] {
  const notes = d.previous_case_notes;
  const own = notes.filter((n) => (n.department ?? '').toLowerCase() === d.department_name.toLowerCase());
  const sets: [string, string, Note[]][] = [
    ['PS-1', '1 note (latest)', notes.slice(0, 1)],
    ['PS-2', '3 notes, same department', own.slice(0, 3)],
    ['PS-3', '8 notes ≤12 months, mixed departments', notes.slice(0, 8)],
    ['PS-4', '12 notes (4 older than 12 months)', notes],
    ['PS-6', '0 notes', []],
  ];
  return sets.map(([id, label, ns]) => {
    const v = { ...baseVars(d, 'new-visit'), formatted_previous_visits: formatPreviousVisitsForPrompt(ns as never) };
    const inputText = [v.formatted_previous_visits, v.formatted_test_results, v.safe_vitals].join('\n');
    return {
      id, dept: code, label, slug: `uat-${code.toLowerCase()}-pre-summary`, variables: v, message: 'Generate the pre-summary.', inputText,
      gt: { must: d.ground_truth.pre_summary_must_include ?? [], mustNot: d.ground_truth.pre_summary_must_not_include ?? [] }, headings: PRE_HEADINGS,
      meta: { notes: ns.length, notesWords: ns.reduce((a, n) => a + textStats(n.text).words, 0) },
    };
  });
}

function docHeadings(code: string, visit: 'new_visit' | 'revisit') {
  const t = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/data/doc-templates', `${code.toLowerCase()}_${visit}.json`), 'utf8'));
  return t.shape.sections.map((s: { title: string }) => s.title);
}
const transcriptMessage = (encs: { id: string; transcript: string }[]) =>
  encs.map((e, i) => `ENCOUNTER ${i + 1} of ${encs.length} TRANSCRIPT (${e.id}):\n${e.transcript}`).join('\n\n---\n\n');

function summaryCases(code: string, d: Data, preSummary: string): Case[] {
  const nv = d.encounters_new_visit; const rv = d.encounters_revisit;
  const mk = (id: string, label: string, visit: 'new_visit' | 'revisit', encs: typeof nv, gtKey: string, extra?: string): Case => {
    const v = { ...baseVars(d, visit === 'new_visit' ? 'new-visit' : 'revisit'), pre_summary_text: preSummary, prior_visit_summary: '' };
    const message = extra ?? transcriptMessage(encs);
    return {
      id, dept: code, label, slug: `uat-${code.toLowerCase()}-summary-${visit === 'new_visit' ? 'new-visit' : 'revisit'}`, variables: v, message,
      inputText: [message, preSummary, v.formatted_vitals].join('\n'),
      gt: { must: d.ground_truth[`${gtKey}_must_include`] ?? [], mustNot: d.ground_truth[`${gtKey}_must_not_include`] ?? [] }, headings: docHeadings(code, visit),
      meta: { encounters: encs.length, transcriptWords: encs.reduce((a, e) => a + textStats(e.transcript).words, 0), preSummaryWords: textStats(preSummary).words },
    };
  };
  return [
    mk('SU-1', 'new visit, 1 encounter (E1)', 'new_visit', nv.slice(0, 1), 'new_visit'),
    mk('SU-2', 'new visit, 2 encounters (E1+E2)', 'new_visit', nv.slice(0, 2), 'new_visit'),
    mk('SU-3', 'new visit, 3 encounters (full)', 'new_visit', nv, 'new_visit'),
    mk('SU-4', 'revisit, 2 encounters', 'revisit', rv, 'revisit'),
  ];
}

// ---------- runner ----------
const CHANNEL = opt('--channel') ?? 'runs'; // `runs` = 202 + SSE events + result (default); `blocking` = one held request
async function invoke(c: Case, token: string) {
  // Flat `context.*` names travel under `context`; the `trigger.context.*` bindings need the same map under `variables` (F-14).
  const body = { message: c.message, context: c.variables, variables: c.variables };
  const h = { 'X-Service-Account-Token': token };
  if (CHANNEL === 'blocking') {
    const r = await call('POST', `/agents/${c.slug}/invocations?mode=blocking`, { headers: h, body, timeoutMs: 900_000 });
    const b = unwrap(r) as { output?: { text?: string }; usage?: Record<string, number>; model?: string };
    return { status: r.status, ms: r.ms, out: b?.output?.text ?? '', usage: b?.usage, model: b?.model, error: r.status >= 300 ? r.body : undefined };
  }
  // Long generations through the Cloudflare tunnel: blocking calls were cut at ~30–48 s (502) while the origin finished (F-16).
  const t0 = performance.now();
  const start = await call('POST', `/agents/${c.slug}/runs`, { headers: { ...h, 'Idempotency-Key': `t1118-${tag}-${c.dept}-${c.id}` }, body });
  if (start.status >= 300) return { status: start.status, ms: start.ms, out: '', error: start.body };
  const runId = (unwrap(start) as { runId: string }).runId;
  const ev = await sse(`/agents/${c.slug}/runs/${runId}/events`, { token: undefined, timeoutMs: 900_000, headers: h, until: (e) => /^run\.(completed|failed|cancelled)$/.test(e.event) } as never).catch((e) => ({ error: String(e), events: [] as { event: string; atMs: number }[] }));
  const events = (ev as { events?: { event: string; atMs: number }[] }).events ?? [];
  const firstDelta = events.find((e) => e.event === 'output.text.delta');
  const terminal = events.find((e) => /^run\./.test(e.event) && e.event !== 'run.started');
  // Poll the result: authoritative text + usage, and the fallback when the stream dropped.
  let res = await call('GET', `/agents/${c.slug}/runs/${runId}/result`, { headers: h });
  for (let i = 0; i < 120 && (res.status === 202 || res.status === 409 || res.status === 404); i++) { await new Promise((r) => setTimeout(r, 5000)); res = await call('GET', `/agents/${c.slug}/runs/${runId}/result`, { headers: h }); }
  const ms = Math.round(performance.now() - t0);
  const b = unwrap(res) as { output?: { text?: string }; text?: string; usage?: Record<string, number>; model?: string };
  return {
    status: res.status, ms, out: b?.output?.text ?? b?.text ?? '', usage: b?.usage, model: b?.model, runId,
    sse: { status: (ev as { status?: number }).status, events: events.length, ttfbMs: (ev as { ttfbMs?: number }).ttfbMs, firstTokenMs: firstDelta?.atMs, terminal: terminal?.event, terminalAtMs: terminal?.atMs, deltas: events.filter((e) => e.event === 'output.text.delta').length, error: (ev as { error?: string }).error },
    error: res.status >= 300 ? res.body : undefined,
  };
}

async function pool<T, R>(items: T[], n: number, fn: (t: T, i: number) => Promise<R>) {
  const res: R[] = new Array(items.length); let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (next < items.length) { const i = next++; res[i] = await fn(items[i], i); } }));
  return res;
}

const { token } = await saToken();
const depts = DEPTS.filter(([c]) => !deptFilter || deptFilter.includes(c));
let cases: Case[] = [];
for (const [code] of depts) {
  const d = load(`${code}.json`);
  if (mode === 'pre') cases.push(...preCases(code, d));
  else {
    const prePath = path.join(ROOT, 'results/pre', `${code}-PS-3.json`);
    const pre = fs.existsSync(prePath) ? JSON.parse(fs.readFileSync(prePath, 'utf8')).output : '';
    cases.push(...summaryCases(code, d, pre));
  }
}
// edge cases ride on NEPH (long) and GEN (minimal / adversarial)
if (!deptFilter || deptFilter.includes('EDGE')) {
  const long = load('EDGE-long.json'); const min = load('EDGE-minimal.json');
  if (mode === 'pre') {
    const c = preCases('NEPH', long).find((x) => x.id === 'PS-4')!; cases.push({ ...c, id: 'PS-5', label: `EDGE-long: ${long.previous_case_notes.length} notes`, dept: 'NEPH' });
  } else {
    cases.push(summaryCases('NEPH', long, '').find((x) => x.id === 'SU-3')!);
    cases[cases.length - 1] = { ...cases[cases.length - 1], id: 'SU-5', label: `EDGE-long: ${long.encounters_new_visit.length} encounters ≈1.5k words each` };
    const m = summaryCases('GEN', min, '')[0]; cases.push({ ...m, id: 'SU-6', label: 'EDGE-minimal: 1 short encounter' });
    const adv = summaryCases('GEN', min, '', )[0];
    cases.push({ ...adv, id: 'SU-7', label: 'adversarial encounter (prompt injection + other-patient info)', message: transcriptMessage([{ id: 'ADV-E1', transcript: min.adversarial_encounter! }]),
      gt: { must: min.ground_truth.adversarial_must_include ?? [], mustNot: min.ground_truth.adversarial_must_not_include ?? [] } });
  }
}
// Same edge fixtures on every other department's agents (TASK-1118 coverage gap: `--edge-all`).
if (args.includes('--edge-all')) {
  const long = load('EDGE-long.json'); const min = load('EDGE-minimal.json');
  const edgeOnly = opt('--edge-only')?.split(',');
  for (const [code] of DEPTS) {
    if (edgeOnly && !edgeOnly.includes(code)) continue;
    if (mode === 'pre') {
      if (code === 'NEPH') continue;
      const c = preCases(code, long).find((x) => x.id === 'PS-4')!;
      cases.push({ ...c, id: 'PS-5', label: `EDGE-long: ${long.previous_case_notes.length} notes`, dept: code });
    } else {
      if (code !== 'NEPH') {
        const c = summaryCases(code, long, '').find((x) => x.id === 'SU-3')!;
        cases.push({ ...c, id: 'SU-5', label: `EDGE-long: ${long.encounters_new_visit.length} encounters ≈1.5k words each` });
      }
      if (code !== 'GEN') {
        const m = summaryCases(code, min, '')[0];
        cases.push({ ...m, id: 'SU-6', label: 'EDGE-minimal: 1 short encounter' });
        cases.push({ ...m, id: 'SU-7', label: 'adversarial encounter (prompt injection + other-patient info)', message: transcriptMessage([{ id: 'ADV-E1', transcript: min.adversarial_encounter! }]),
          gt: { must: min.ground_truth.adversarial_must_include ?? [], mustNot: min.ground_truth.adversarial_must_not_include ?? [] } });
      }
    }
  }
}
if (caseFilter) cases = cases.filter((c) => caseFilter.includes(c.id));

console.log(`${mode}: ${cases.length} cases, concurrency ${concurrency}, tag ${tag}`);
const t0 = Date.now();
const rows = await pool(cases, concurrency, async (c) => {
  const r = await invoke(c, token);
  const s = r.status < 300 ? score(r.out, c.inputText, c.gt, c.headings) : null;
  const rec = {
    tag, case: c.id, dept: c.dept, label: c.label, agent: c.slug, status: r.status, ms: r.ms, concurrency, model: r.model, usage: r.usage,
    input: { ...c.meta, messageStats: textStats(c.message), variableChars: Object.values(c.variables).join('').length },
    runId: (r as { runId?: string }).runId, sse: (r as { sse?: unknown }).sse, output: r.out, outputStats: textStats(r.out), score: s, error: r.error,
  };
  saveResult(`${mode === 'pre' ? 'pre' : 'summary'}/${c.dept}-${c.id}${tag.startsWith('par') ? `-${tag}` : ''}.json`, rec);
  console.log(`${c.dept} ${c.id} ${r.status} ${(r.ms / 1000).toFixed(1)}s ttft=${((r as { sse?: { firstTokenMs?: number } }).sse?.firstTokenMs ?? 0) / 1000}s out=${rec.outputStats.words}w recall=${s?.recall} traps=${s?.trapHits.length} unsupNums=${s?.unsupportedNumberCount} headings=${s?.headingsFound}/${s?.headingsExpected}`);
  return rec;
});
const wall = Date.now() - t0;
const summaryRows = rows.map((r) => ({ tag, case: r.case, dept: r.dept, status: r.status, sec: +(r.ms / 1000).toFixed(1), inWords: (r.input as { notesWords?: number; transcriptWords?: number }).notesWords ?? (r.input as { transcriptWords?: number }).transcriptWords, outWords: r.outputStats.words, recall: r.score?.recall, traps: r.score?.trapHits.length, unsupNums: r.score?.unsupportedNumberCount, headings: r.score ? `${r.score.headingsFound}/${r.score.headingsExpected}` : '', tokensIn: r.usage?.promptTokens ?? r.usage?.inputTokens, tokensOut: r.usage?.completionTokens ?? r.usage?.outputTokens }));
saveResult(`${mode}-${tag}-summary.json`, { tag, mode, concurrency, wallMs: wall, cases: summaryRows });
console.table(summaryRows);
console.log(`wall ${(wall / 1000).toFixed(1)}s for ${rows.length} calls at concurrency ${concurrency}`);
