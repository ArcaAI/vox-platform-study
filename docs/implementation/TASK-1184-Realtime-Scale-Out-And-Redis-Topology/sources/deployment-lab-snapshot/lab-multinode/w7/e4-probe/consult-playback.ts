/**
 * TASK-1184 W7 E-11 playback driver (lab tooling): ONE consultation-bound realtime STT session through the public
 * SDK, then the recording played back through the API.
 *
 *   POST consultations/open → POST audio/transcription-jobs/stream/session {consultationId} → POST :id/start {sessionId}
 *   → socket (ticket) streams a 16 kHz mono PCM16 WAV in 80 ms frames → POST :id/stop {waitForFinal} → GET :id/recording
 *   → GET every part's presigned URL (the WAV bytes) → report sizes, an audio header check (RIFF/WAVE or OggS) and a sha256 per part.
 *
 * Identity (no secret is ever printed or written to the output):
 *   HOPE_API_URL     gateway base URL
 *   HOPE_API_KEY     an API key WITH consultation scopes (consultation:session:write/read), or
 *   HOPE_BEARER      a user access token (a clinician) — sent as Authorization: Bearer
 *   CLINICIAN_USER_ID  required for a key/service-account caller (TASK-933); omit for a clinician token
 *   PATIENT_ID       an external patient id that holds an AI_DOCUMENTATION consent grant (D-3: a person records it)
 *   HOPE_STT_AGENT_SLUG / DEPARTMENT_ID  optional
 * args: --audio <wav> --duration-s <n> --out <dir>
 *
 * REST calls carry the caller's own credential (Bearer or X-API-Key); the SDK HopeClient is used only for the realtime
 * socket (session-ticket auth), because it takes no user bearer.
 * Output: <out>/playback.json. Exit 0 only if the stop came back with a final transcript AND every recording part
 * downloaded as a WAV (or the route answered RECORDING_NOT_READY, which is reported, not hidden).
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';
import { HopeClient } from '@arcaai/vox-node';

const { values: a } = parseArgs({ options: { audio: { type: 'string' }, 'duration-s': { type: 'string', default: '60' }, out: { type: 'string' } } });
const BASE = process.env.HOPE_API_URL!.replace(/\/+$/, '');
const FRAME_MS = 80, FRAME_BYTES = (16000 * 2 * FRAME_MS) / 1000;
const pcm = readFileSync(a.audio!).subarray(44);
const out = a.out!; mkdirSync(out, { recursive: true });
const report: Record<string, unknown> = { startedAt: new Date().toISOString(), steps: [] as unknown[] };
const step = (name: string, detail: Record<string, unknown> = {}) => { (report.steps as unknown[]).push({ t: new Date().toISOString(), name, ...detail }); console.log(name, JSON.stringify(detail)); };
const save = () => writeFileSync(`${out}/playback.json`, JSON.stringify(report, null, 1));

const auth: Record<string, string> = process.env.HOPE_BEARER ? { Authorization: `Bearer ${process.env.HOPE_BEARER}` } : { 'X-API-Key': process.env.HOPE_API_KEY! };
// HopeClient takes only apiKey or serviceAccount (no user bearer), so every REST call goes through api() with the
// caller's own credential; the SDK is used only for the realtime socket, which authenticates with the session ticket.
const hope = new HopeClient({ baseUrl: BASE, timeout: 30000, maxRetries: 2 } as any);
async function api(method: string, path: string, body?: unknown, timeoutMs = 30000): Promise<any> {
  const r = await fetch(`${BASE}/api/v1/${path}`, { method, headers: { ...auth, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
  const txt = await r.text(); let j: any = {}; try { j = txt ? JSON.parse(txt) : {}; } catch { j = { raw: txt.slice(0, 200) }; }
  if (!r.ok) { const e: any = new Error(`${method} ${path} -> HTTP ${r.status} ${j?.code ?? ''} ${String(j?.message ?? '').slice(0, 200)}`); e.status = r.status; e.body = j; throw e; }
  return j;
}

async function main(): Promise<number> {
  const open = await api('POST', 'consultations/open', {
    patientId: process.env.PATIENT_ID!,
    ...(process.env.CLINICIAN_USER_ID ? { clinicianUserId: process.env.CLINICIAN_USER_ID } : {}),
    ...(process.env.DEPARTMENT_ID ? { departmentId: process.env.DEPARTMENT_ID } : {}),
  });
  const c = open.consultation ?? open; const id = c.id ?? open.id;
  report.consultationId = id;
  step('open', { consultationId: id, isNew: open.isNew, recordable: open.recordable ?? c.recordable, status: c.status ?? c.lifecycleStatus });
  if ((open.recordable ?? c.recordable) === false) { step('not-recordable'); return 2; }

  const session = await api('POST', 'audio/transcription-jobs/stream/session', { consultationId: id, sampleRate: 16000, ...(process.env.HOPE_STT_AGENT_SLUG ? { agentSlug: process.env.HOPE_STT_AGENT_SLUG } : {}) });
  report.sessionId = session.sessionId;
  const st = await api('POST', `consultations/${id}/start`, { sessionId: session.sessionId });
  step('start', { sessionId: session.sessionId, state: st.status ?? st.state ?? st.captureState });
  const socket = hope.stt.socket(session, { refreshTicket: (sid: string) => api('POST', `audio/transcription-jobs/stream/session/${encodeURIComponent(sid)}/refresh-ticket`) } as any) as any;
  let finals = 0; socket.on('transcript', (t: any) => { if (t?.isFinal) finals++; });
  socket.on('error', (e: any) => step('socket-error', { message: String(e?.message ?? e).slice(0, 160) }));
  await socket.connect();

  const dur = Number(a['duration-s']) * 1000, t0 = Date.now(); let sent = 0, k = 0;
  const frames = Math.floor(pcm.length / FRAME_BYTES);
  for (let n = 0; Date.now() - t0 < dur; n++) {
    const wait = t0 + n * FRAME_MS - Date.now(); if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    const off = (k++ % frames) * FRAME_BYTES;
    try { socket.sendPcm16(new Uint8Array(pcm.subarray(off, off + FRAME_BYTES))); sent++; } catch { /* backpressure: next frame */ }
  }
  step('streamed', { framesSent: sent, liveFinals: finals });

  const stop = await api('POST', `consultations/${id}/stop`, { waitForFinal: true }, 180000);
  const ft = stop.finalTranscript;
  step('stop', { finalTranscript: ft?.state, status: stop.status, sessionId: stop.sessionId });
  try { if (socket.connected) socket.close(); await Promise.race([socket.waitForClosed(), new Promise((r) => setTimeout(r, 10000))]); } catch { /* closed */ }

  // Playback: the recording route, then each part's presigned URL (what a player would fetch).
  let rec: any; let ok = ft?.state === 'complete';
  for (let i = 0; i < 12; i++) {
    const r = await fetch(`${BASE}/api/v1/consultations/${id}/recording`, { headers: auth });
    const body = await r.json().catch(() => ({}));
    if (r.status === 200) { rec = body; break; }
    step('recording-not-yet', { http: r.status, code: (body as any)?.code ?? (body as any)?.error?.code });
    await new Promise((res) => setTimeout(res, 5000));
  }
  if (!rec) { step('recording-unavailable'); save(); return 3; }
  const parts = (rec.parts ?? rec.items ?? []) as any[];
  step('recording', { parts: parts.length, durationMs: rec.durationMs });
  const got: unknown[] = [];
  for (const p of parts) {
    if (!p.url) { got.push({ id: p.id, url: null }); ok = false; continue; }
    const r = await fetch(p.url);
    const buf = Buffer.from(await r.arrayBuffer());
    const magic = buf.subarray(0, 4).toString(); const wav = (magic === 'RIFF' && buf.subarray(8, 12).toString() === 'WAVE') || magic === 'OggS'; // consultation parts are stored as OGG
    const u = new URL(p.url); got.push({ id: p.id, objectPath: decodeURIComponent(u.pathname), urlHost: u.host, http: r.status, bytes: buf.length, contentType: r.headers.get('content-type'), audioMagic: magic, audioOk: wav, sha256: createHash('sha256').update(buf).digest('hex').slice(0, 16), startMs: p.startMs, encounterSeq: p.encounterSeq });
    if (r.status !== 200 || !wav || buf.length < 1000) ok = false;
  }
  report.playback = got; step('played', { parts: got });
  return ok ? 0 : 4;
}

main().then((code) => { report.exit = code; save(); process.exit(code); }).catch((e) => { report.error = String(e?.code ?? '') + ' ' + String(e?.message ?? e).slice(0, 300); save(); console.error(report.error); process.exit(1); });
