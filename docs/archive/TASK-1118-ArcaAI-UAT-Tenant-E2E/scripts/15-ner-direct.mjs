// TASK-1118 activity 2.7 — invoke the UAT medical NER agent directly on each department's transcript.
// Records entity counts, types, offsets and how many offsets actually point at the entity text.
import fs from 'node:fs';
import path from 'node:path';
import { call, unwrap, saveResult, textStats, ROOT } from './lib.mjs';
import { saToken } from './verify-sa.mjs';
import { DEPTS } from './depts.mjs';

const { token } = await saToken();
const h = { 'X-Service-Account-Token': token };
const slug = 'uat-medical-ner';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rows = [];
for (const [code] of DEPTS) {
  const d = JSON.parse(fs.readFileSync(path.join(ROOT, 'testdata', `${code}.json`), 'utf8'));
  const text = d.encounters_new_visit[0].transcript;
  const t0 = Date.now();
  const start = await call('POST', `/agents/${slug}/runs`, { headers: { ...h, 'Idempotency-Key': `ner-${code}-${t0}` }, body: { text } });
  const runId = unwrap(start)?.runId ?? unwrap(start)?.id;
  let run; let result;
  for (let i = 0; runId && i < 60; i++) {
    await sleep(2000);
    run = unwrap(await call('GET', `/agents/${slug}/runs/${runId}`, { headers: h }));
    if (/COMPLETED|FAILED|CANCELLED/i.test(run?.status ?? '')) break;
  }
  if (runId) result = unwrap(await call('GET', `/agents/${slug}/runs/${runId}/result`, { headers: h }));
  const out = result?.output ?? result ?? {};
  const entities = out.entities ?? out.data?.entities ?? (Array.isArray(out) ? out : []);
  const span = (e) => [e.start ?? e.startOffset ?? e.start_char ?? e.begin, e.end ?? e.endOffset ?? e.end_char];
  const exact = entities.filter((e) => { const [a, b] = span(e); return a != null && text.slice(a, b) === (e.text ?? e.word ?? e.value); }).length;
  const withSpan = entities.filter((e) => span(e)[0] != null).length;
  const types = {}; for (const e of entities) { const t = e.label ?? e.type ?? e.entity ?? '?'; types[t] = (types[t] ?? 0) + 1; }
  const row = { dept: code, startStatus: start.status, startError: start.status >= 300 ? start.body : undefined, runId, status: run?.status, seconds: +((Date.now() - t0) / 1000).toFixed(1), input: textStats(text), entities: entities.length, withOffsets: withSpan, offsetsExact: exact, types, meanConfidence: entities.length ? +(entities.reduce((s, e) => s + (e.confidence ?? e.score ?? 0), 0) / entities.length).toFixed(2) : null, outputKeys: Object.keys(out).slice(0, 10), entityList: entities.map((e) => ({ text: e.text, label: e.label, start: e.start, end: e.end, score: +Number(e.score ?? 0).toFixed(2), assertion: e.assertion })), rawHead: entities.length ? undefined : JSON.stringify(result ?? {}).slice(0, 600) };
  console.log(JSON.stringify({ ...row, entityList: undefined, types: Object.keys(types).length }).slice(0, 420));
  rows.push(row);
}
saveResult('15-ner-direct.json', rows);
