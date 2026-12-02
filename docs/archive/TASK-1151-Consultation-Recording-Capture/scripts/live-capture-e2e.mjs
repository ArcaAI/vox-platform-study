// TASK-1151 AC-10 — real audio through the deployed stack: consultation → WS stream → STT finalize
// → GET admin recording → the stored object plays back. Restores the tenant's capture mode on exit.
// Uses the TASK-1118 helpers and their local, uncommitted .session credentials; no credential is printed.
// Usage: node live-capture-e2e.mjs [seconds]    (env HOPE_API, default the dev cluster)
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { API, call, unwrap } from '../../TASK-1118-ArcaAI-UAT-Tenant-E2E/scripts/lib.mjs';
import { saToken } from '../../TASK-1118-ArcaAI-UAT-Tenant-E2E/scripts/verify-sa.mjs';
import { taToken } from '../../TASK-1118-ArcaAI-UAT-Tenant-E2E/scripts/ta.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../../../..');
const WebSocket = createRequire(path.join(REPO, 'apps/api/package.json'))('ws');
const WAV = path.join(REPO, 'docs/implementation/TASK-1118-ArcaAI-UAT-Tenant-E2E/testdata/audio/DERM-rv-e1.wav');
const SECONDS = Number(process.argv[2] ?? 20);
const WS_ORIGIN = API.replace(/^http/, 'ws').replace(/\/api\/v1$/, '');
const FRAME_BYTES = 640; // 20 ms at 16 kHz s16le
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const { token: sa } = await saToken();
const svc = { 'X-Service-Account-Token': sa };
const admin = await taToken();
const results = [];

async function setCaptureMode(captureMode) {
  const current = await call('GET', '/admin/tenant-frontend-config', { token: admin });
  const version = unwrap(current)?.version;
  const r = await call('PUT', '/admin/tenant-frontend-config', {
    token: admin,
    headers: version === undefined ? {} : { 'If-Match': `"${version}"` },
    body: { captureMode },
  });
  if (r.status !== 200) throw new Error(`set captureMode ${captureMode}: ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
}

// The TASK-1118 synthetic GEN patient, shaped the way 07-consultation-path.mjs opens a consultation.
function consultationContext(eventId) {
  const d = JSON.parse(fs.readFileSync(path.join(REPO, 'docs/implementation/TASK-1118-ArcaAI-UAT-Tenant-E2E/testdata/GEN.json'), 'utf8'));
  return {
    encounter: {
      doctor_id: 'UAT-DR-GEN',
      doctor_first_name: 'Uat',
      doctor_last_name: `${d.department_name.split(' ')[0]}doc`,
      event_id: eventId,
      department_code: 'GEN',
      department_name: d.department_name,
      visit_type: 'new-visit',
    },
    patient: { patient_name: d.patient.patient_name, mrn: 'MRN-GEN-0001', age: String(d.patient.age), dob: d.patient.dob, gender: d.patient.gender },
    vitals: d.vitals,
    investigations: d.investigations,
    previous_case_notes: { notes: d.previous_case_notes.slice(0, 2).map(({ id, ...n }) => n) },
  };
}

async function stream(label) {
  const patientId = `e2e-1151-${label}-${Date.now()}`;
  const open = await call('POST', '/consultations/open', { headers: svc, body: { patientId, context: consultationContext(patientId) } });
  if (open.status >= 300) throw new Error(`open: ${open.status} ${JSON.stringify(open.body).slice(0, 400)}`);
  const id = unwrap(open).id;
  const start = await call('POST', `/consultations/${id}/start`, { headers: svc, body: {} });
  if (start.status >= 300) throw new Error(`start: ${start.status} ${JSON.stringify(start.body).slice(0, 400)}`);
  const s = await call('POST', '/audio/transcription-jobs/stream/session', { headers: svc, body: { sampleRate: 16000, consultationId: id } });
  if (s.status !== 201) throw new Error(`session: ${s.status} ${JSON.stringify(s.body).slice(0, 400)}`);
  const { sessionId, ticket } = unwrap(s);
  log(label, 'consultation', id, 'session', sessionId);

  const pcm = fs.readFileSync(WAV).subarray(44, 44 + SECONDS * 32000);
  const ws = new WebSocket(`${WS_ORIGIN}/ws/stt/stream?sessionId=${encodeURIComponent(sessionId)}&ticket=${encodeURIComponent(ticket)}`);
  let finals = 0;
  const closed = new Promise((resolve) => {
    ws.on('message', (d) => {
      try {
        const m = JSON.parse(d.toString());
        if (m.type === 'transcript' && m.isFinal) finals += 1;
        if (m.type === 'error') log(label, 'ws error', m.code);
        if (m.type === 'status' && m.status === 'closed') resolve('closed');
      } catch {}
    });
    ws.on('close', () => resolve('socket-closed'));
    ws.on('error', (e) => log(label, 'ws failure', e.message));
  });
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  for (let at = 0; at < pcm.length; at += FRAME_BYTES) {
    ws.send(pcm.subarray(at, at + FRAME_BYTES));
    await sleep(20);
  }
  ws.send(JSON.stringify({ type: 'stop' }));
  const end = await Promise.race([closed, sleep(120_000).then(() => 'timeout')]);
  ws.close();
  const stop = await call('POST', `/consultations/${id}/stop`, { headers: svc, body: { waitForFinal: true } });
  log(label, 'stream end', end, 'finals', finals, 'stop', stop.status);
  return { id, sessionId, finals };
}

async function recordingOf(id) {
  let last;
  for (let i = 0; i < 20; i += 1) {
    last = await call('GET', `/admin/consultations/${id}/recording`, { token: admin });
    if (last.status === 200) return last;
    await sleep(3000);
  }
  return last;
}

const original = unwrap(await call('GET', '/admin/tenant-frontend-config', { token: admin }))?.captureMode ?? null;
log('API', API, 'tenant captureMode was', original);
try {
  await setCaptureMode(null);
  const captured = await stream('default');
  const rec = await recordingOf(captured.id);
  const body = unwrap(rec);
  const part = body?.parts?.[0];
  let playback = null;
  if (part?.url) {
    const res = await fetch(part.url);
    const bytes = Buffer.from(await res.arrayBuffer());
    playback = { status: res.status, bytes: bytes.length, magic: bytes.subarray(0, 4).toString('latin1') };
  }
  results.push({
    case: 'no opinion → platform default → recording plays',
    status: rec.status,
    codec: body?.codec,
    totalMs: body?.totalMs,
    parts: body?.parts?.length,
    finals: captured.finals,
    playback,
    pass: rec.status === 200 && body?.parts?.length === 1 && body?.totalMs > 0 && playback?.status === 200 && playback.bytes > 1000,
    consultationId: captured.id,
    sessionId: captured.sessionId,
  });

  await setCaptureMode('NONE');
  const none = await stream('none');
  const noneRec = await call('GET', `/admin/consultations/${none.id}/recording`, { token: admin });
  results.push({
    case: 'NONE → no recording',
    status: noneRec.status,
    code: noneRec.body?.code,
    finals: none.finals,
    pass: noneRec.status === 404 && noneRec.body?.code === 'RECORDING_NOT_READY' && none.finals > 0,
    consultationId: none.id,
    sessionId: none.sessionId,
  });
} finally {
  await setCaptureMode(original);
  log('restored captureMode', original);
}
console.log(JSON.stringify(results, null, 2));
process.exit(results.every((r) => r.pass) ? 0 : 1);
