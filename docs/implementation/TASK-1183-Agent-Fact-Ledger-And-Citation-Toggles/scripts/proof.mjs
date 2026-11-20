// TASK-1177 — cluster proof on the ArcaAI UAT tenant: does an encounter get a fact ledger, and what
// does the note's coverage say? One consultation, one encounter, real voiced audio uploaded as an
// `audio` attachment (its transcript counts toward the ledger's input, like a recorded segment).
//
// Usage: node fact-ledger-proof.mjs <label> [DEPT=GEN]
//   label — free text recorded with the result (e.g. "ledger-on-baseline", "ledger-off").
// Writes ../evidence/<label>-<ts>.json. Reuses the TASK-1118 session helpers (service account for the
// consultation, tenant admin for the admin reads); credentials stay in that folder's gitignored .session/.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { call, unwrap } from '../../TASK-1118-ArcaAI-UAT-Tenant-E2E/scripts/lib.mjs';
import { saToken } from '../../TASK-1118-ArcaAI-UAT-Tenant-E2E/scripts/verify-sa.mjs';
import { taToken, T as UAT_TENANT } from '../../TASK-1118-ArcaAI-UAT-Tenant-E2E/scripts/ta.mjs';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const UAT = path.resolve(HERE, '../../TASK-1118-ArcaAI-UAT-Tenant-E2E');
const label = process.argv[2] ?? 'run';
const code = 'GEN'; // test data set
const dept = process.argv[3]; // routing department (RAD → -on workflow, LAB → -off workflow)
if (!dept) throw new Error('usage: node proof.mjs <label> <RAD|LAB>');
const tag = `t1183-${label}-${Date.now()}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const d = JSON.parse(fs.readFileSync(path.join(UAT, 'testdata', `${code}.json`), 'utf8'));
const wav = fs.readFileSync(path.join(UAT, 'testdata', 'audio', `${code}-nv-e1.wav`));

const { token: sa } = await saToken();
const h = { 'X-Service-Account-Token': sa };
const rec = { label, tag, dept, data: code, tenantId: UAT_TENANT, steps: {} };

async function poll(what, fn, maxMs, everyMs = 5000) {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return { ms: Date.now() - t0, value: v };
    if (Date.now() - t0 > maxMs) return { ms: Date.now() - t0, value: null };
    await sleep(everyMs);
  }
}

// 1. open + start (new visit, one encounter)
const context = {
  encounter: {
    doctor_id: `UAT-DR-${dept}`,
    doctor_first_name: 'Uat',
    doctor_last_name: 'Ledgerdoc',
    event_id: tag,
    department_code: dept,
    department_name: dept,
    visit_type: 'new-visit',
    appointment_at: '2026-11-11T09:00:00+05:30',
  },
  patient: { patient_name: d.patient.patient_name, mrn: `MRN-${tag}`, age: String(d.patient.age), dob: d.patient.dob, gender: d.patient.gender },
  vitals: d.vitals,
  investigations: d.investigations,
};
const open = await call('POST', '/consultations/open', { headers: h, body: { patientId: `PAT-${tag}`, context } });
rec.steps.open = { status: open.status, id: unwrap(open)?.id, err: open.status >= 300 ? open.body : undefined };
if (open.status >= 300) throw new Error(`open ${open.status} ${JSON.stringify(open.body).slice(0, 400)}`);
const id = unwrap(open).id;
log('opened', id);
const start = await call('POST', `/consultations/${id}/start`, { headers: h, body: {} });
rec.steps.start = { status: start.status, err: start.status >= 300 ? start.body : undefined };

// 2. audio attachment: declare → upload → complete
const sha256 = crypto.createHash('sha256').update(wav).digest('hex');
const decl = await call('POST', `/consultations/${id}/attachments`, {
  headers: h,
  body: { kind: 'audio', mime: 'audio/wav', sizeBytes: wav.length, sha256, fileName: `${code}-nv-e1.wav` },
});
const att = unwrap(decl);
rec.steps.declare = { status: decl.status, body: decl.status >= 300 ? decl.body : { id: att?.id, uploadUrl: Boolean(att?.uploadUrl ?? att?.upload?.url) } };
if (decl.status >= 300) throw new Error(`declare ${decl.status} ${JSON.stringify(decl.body).slice(0, 400)}`);
const attId = att.id ?? att.attachmentId;
const form = new FormData();
form.append('file', new Blob([wav], { type: 'audio/wav' }), `${code}-nv-e1.wav`);
const up = await call('POST', `/consultations/${id}/attachments/${attId}/content`, { headers: h, body: form });
rec.steps.upload = { status: up.status, err: up.status >= 300 ? up.body : undefined };
const done = await call('POST', `/consultations/${id}/attachments/${attId}/complete`, { headers: h, body: {} });
rec.steps.complete = { status: done.status, err: done.status >= 300 ? done.body : undefined };
log('attachment', attId, 'upload', up.status, 'complete', done.status);

// 3. wait for the attachment's transcript (it must exist BEFORE stop to be part of the encounter's input)
const tr = await poll(
  'transcript',
  async () => {
    const r = await call('GET', `/consultations/${id}/context?type=TRANSCRIPT`, { headers: h });
    const items = [unwrap(r)].flat().flatMap((x) => (Array.isArray(x?.items) ? x.items : Array.isArray(x) ? x : [x])).filter(Boolean);
    return items.find((i) => (i.type ?? i.contextType) === 'TRANSCRIPT' && (i.metaData?.origin ?? i.metadata?.origin) === 'attachment_audio') ?? null;
  },
  10 * 60_000,
);
rec.steps.transcript = { waitedMs: tr.ms, found: Boolean(tr.value), itemId: tr.value?.id };
log('transcript', tr.value ? `found after ${tr.ms} ms` : 'NOT found');

// 4. stop (EncounterStopped is the ledger trigger)
const stop = await call('POST', `/consultations/${id}/stop`, { headers: h, body: { waitForFinal: false } });
rec.steps.stop = { status: stop.status, err: stop.status >= 300 ? stop.body : undefined };
log('stopped', stop.status);

// 5. give the ledger job its window (it completes 10–27 s after a stop when on), then generate the note
await sleep(60_000);
const sum = await call('POST', `/consultations/${id}/summary/async`, { headers: { ...h, 'Idempotency-Key': `${tag}-sum` }, body: {} });
rec.steps.summaryEnqueue = { status: sum.status, err: sum.status >= 300 ? sum.body : undefined };
const note = await poll(
  'note',
  async () => {
    const r = await call('GET', `/consultations/${id}/summary/latest`, { headers: h });
    const b = r.status === 200 ? unwrap(r) : null;
    return b && (b.content || b.sections?.length) ? b : null;
  },
  15 * 60_000,
  8000,
);
const noteText = JSON.stringify(note.value ?? '');
rec.noteCitationMarkers = (noteText.match(/\[[SRA]\d+[^\]]*\]|\[E\d+-F\d+[^\]]*\]/g) ?? []).length;
rec.noteMarkerSample = (noteText.match(/\[[SRA]\d+[^\]]*\]/g) ?? []).slice(0, 5);
rec.noteChars = noteText.length;
rec.steps.note = { waitedMs: note.ms, found: Boolean(note.value), noteId: note.value?.id ?? note.value?.summaryId ?? null };
log('note', note.value ? `after ${note.ms} ms` : 'NOT ready');

// 6. admin reads (tenant admin): ledger items, AI activity, coverage
const ta = await taToken();
const adm = { token: ta, tenant: UAT_TENANT };
const ctx = await call('GET', `/consultations/${id}/context`, { headers: h });
const allItems = [unwrap(ctx)].flat().flatMap((x) => (Array.isArray(x?.items) ? x.items : Array.isArray(x) ? x : [x])).filter(Boolean);
rec.contextTypes = allItems.map((i) => i.type ?? i.contextType).sort();
rec.factLedgerItems = allItems.filter((i) => (i.type ?? i.contextType) === 'FACT_LEDGER').length;
const act = await call('GET', `/admin/consultations/${id}/activity`, adm);
const acts = [unwrap(act)].flat().flatMap((x) => (Array.isArray(x?.items) ? x.items : Array.isArray(x) ? x : [x])).filter(Boolean);
rec.activity = { status: act.status, kinds: acts.map((a) => `${a.kind ?? a.activityKind}:${a.status ?? ''}${a.errorCode ? `:${a.errorCode}` : ''}`) };
const noteId = rec.steps.note.noteId;
if (noteId) {
  const cov = await call('GET', `/admin/consultations/${id}/notes/${noteId}/coverage-gaps`, adm);
  const c = unwrap(cov);
  rec.coverage = { status: cov.status, coverageStatus: c?.status, gapKinds: (c?.gaps ?? []).map((g) => g.kind) };
}
rec.consultationId = id;

const outDir = path.join(HERE, '..', 'evidence');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, `${tag}.json`), JSON.stringify(rec, null, 2));
log('RESULT', JSON.stringify({ label, id, noteCitationMarkers: rec.noteCitationMarkers, factLedgerItems: rec.factLedgerItems, activity: rec.activity.kinds, coverage: rec.coverage }));
