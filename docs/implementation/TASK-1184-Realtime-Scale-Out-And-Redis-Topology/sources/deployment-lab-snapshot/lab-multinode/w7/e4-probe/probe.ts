/**
 * TASK-1184 W7 E-4 / E-6 probe (lab tooling): N realtime STT sessions WITH the SDK's automatic resume and replay
 * ring ON, recording what the client was told. Built from hope-v2 `packages/vox-node` source (esbuild alias, see
 * build.sh). Unlike scripts/load/stt-concurrency (resume OFF, a drop = a loss), this counts what survives.
 * Per session it records: frames sent (client seq), the highest `audio_ack` seq received (acks are cumulative),
 * resumes, close codes and errors. A separate verifier (verify.py) compares that with the seqs in Redis.
 * env: HOPE_API_URL, HOPE_API_KEY, HOPE_STT_AGENT_SLUG   args: --n --duration-s --out --audio <wav> [--stagger-ms] [--hold-s]
 * --hold-s keeps each session open after its last frame (before finalize) so verify.py can read the stream.
 * --client naive (default): frames go out whenever sendPcm16 accepts them, including on `ready`. That can be BEFORE the
 *   SDK's resume handshake (E-4 finding: vox-node resume() sets the socket, waits for `ready`, emits `ready`, and only
 *   then sends `{type:'resume', audioFromSeq}`), so the gateway numbers them from its own counter.
 * --client gated: after a socket closes, nothing is sent until `resumed` (the handshake and the ring replay are out).
 * --max-resume / --resume-delay-ms: the SDK's resume budget (default 30 x 500 ms).
 * --log-finals: also record every FINAL transcript (seq, startTime, endTime, ms since the first frame, text length) so a
 *   latency computed from `endTime` can be checked against when the final actually arrived (E-2 caveat #53).
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { HopeClient } from '@arcaai/vox-node';

const { values: a } = parseArgs({ options: { n: { type: 'string', default: '50' }, 'duration-s': { type: 'string', default: '240' }, out: { type: 'string' }, audio: { type: 'string' }, 'stagger-ms': { type: 'string', default: '100' }, 'hold-s': { type: 'string', default: '0' }, client: { type: 'string', default: 'naive' }, 'max-resume': { type: 'string', default: '30' }, 'resume-delay-ms': { type: 'string', default: '500' }, 'log-finals': { type: 'boolean', default: false } } });
const LOG_FINALS = a['log-finals'] === true;
const GATED = a.client === 'gated';
const N = Number(a.n), DUR = Number(a['duration-s']) * 1000, STAGGER = Number(a['stagger-ms']), HOLD = Number(a['hold-s']) * 1000;
const FRAME_MS = 80, FRAME_BYTES = 16000 * 2 * FRAME_MS / 1000; // 16 kHz mono PCM16
const wav = readFileSync(a.audio!); const pcm = wav.subarray(44);

type Rec = { sessionId: string; startedAt: number; framesSent: number; framesQueued: number; maxAck: number; ackCount: number; lastAckAt: number;
  resumes: number[]; closes: { t: number; code?: number; reason?: string }[]; sdkCloses?: { t: number; code?: number; resuming?: boolean }[]; errors: string[]; readyCount: number; finished: boolean; finishedAt?: number; gate?: boolean;
  raw?: [number, number, number][]; rawSeen?: Set<number>; rawDupSeq?: number; rawDupFinalSeq?: number;
  // TASK-1184 W8 E2: every socket the SDK opens (attempts), every close the CLIENT starts (4408 CONNECT_TIMEOUT and 4504
  // ACK_STALL are local and a failed resume attempt emits no SDK close), and transport errors before `open`.
  /* r13 (E-6 §24): 1 s samples from the first frame: ua = framesSent - maxAck (held in the SDK replay ring), bl = gated backlog */
  uaT0?: number; ua?: number[]; bl?: number[]; unackedPeak?: { n: number; t: number };
  opens?: number[]; replayLost?: { t: number; message: string }[]; localCloses?: { t: number; code?: number; reason?: string }[]; openErrors?: number[];
  firstFrameAt?: number; finals?: { seq?: number; startTime?: number; endTime?: number; atMs: number; chars: number; type?: string }[] };
const recs = new Map<string, Rec>();

// Tap every socket the SDK opens: inbound audio_ack / ready / resumed, and close codes, keyed by ?sessionId=.
const Native = globalThis.WebSocket;
globalThis.WebSocket = class Tapped extends Native {
  constructor(url: string | URL, protocols?: string | string[]) {
    super(url, protocols);
    const sid = new URL(String(url)).searchParams.get('sessionId');
    if (!sid) return;
    this.sid = sid;
    { const r = recs.get(sid); if (r) (r.opens ??= []).push(Date.now()); }
    let opened = false;
    this.addEventListener('open', () => { opened = true; });
    this.addEventListener('error', () => { if (opened) return; const r = recs.get(sid); if (r) (r.openErrors ??= []).push(Date.now()); });
    this.addEventListener('message', (ev: MessageEvent) => {
      if (typeof ev.data !== 'string') return;
      let m: any; try { m = JSON.parse(ev.data); } catch { return; }
      const r = recs.get(sid); if (!r) return;
      if (m.type === 'audio_ack' && typeof m.seq === 'number') { r.ackCount++; if (m.seq > r.maxAck) r.maxAck = m.seq; r.lastAckAt = Date.now(); }
      if (m.type === 'ready') r.readyCount++;
      // TASK-1184 E-6 r8 (OD-W7-60): inbound idle-liveness pongs, epoch ms
      if (m.type === 'pong') ((r as any).pongs ??= []).push(Date.now());
      // TASK-1184 (2026-11-22): the RAW wire view of results, before the SDK's seq dedup (vox-node edc119391). The gateway
      // re-sends a result with its ORIGINAL seq on resume; rawDupSeq counts those re-sends, `finals` (SDK events) the ones
      // that got through. [seq, ms since first frame, final 0/1]
      if (LOG_FINALS && m.type === 'transcript' && typeof m.seq === 'number') {
        r.raw ??= []; r.rawSeen ??= new Set<number>();
        const fin = (m.isFinal ?? m.is_final ?? m.final) ? 1 : 0;
        r.raw.push([m.seq, Date.now() - (r.firstFrameAt ?? Date.now()), fin]);
        if (r.rawSeen.has(m.seq)) { r.rawDupSeq = (r.rawDupSeq ?? 0) + 1; if (fin) r.rawDupFinalSeq = (r.rawDupFinalSeq ?? 0) + 1; } else r.rawSeen.add(m.seq);
      }
    });
    this.addEventListener('close', (ev: CloseEvent) => { const r = recs.get(sid); if (!r) return; r.closes.push({ t: Date.now(), code: ev.code, reason: ev.reason ? String(ev.reason).slice(0, 120) : undefined }); /* r9: 1013 SESSION_STORE_UNAVAILABLE vs a 1013 shed */ if (GATED) r.gate = false; });
  }
  sid?: string;
  // TASK-1184 E-6 r8 (OD-W7-60): outbound idle-liveness pings, epoch ms
  send(data: any): void {
    if (typeof data === 'string' && data.includes('"ping"')) { const r = this.sid ? recs.get(this.sid) : undefined; if (r) ((r as any).pings ??= []).push(Date.now()); }
    super.send(data);
  }
  close(code?: number, reason?: string): void {
    const r = this.sid ? recs.get(this.sid) : undefined;
    if (r) (r.localCloses ??= []).push({ t: Date.now(), code, reason });
    super.close(code, reason);
  }
} as typeof WebSocket;

const hope = new HopeClient({ baseUrl: process.env.HOPE_API_URL!, apiKey: process.env.HOPE_API_KEY!, timeout: 30000, maxRetries: 2 });

async function runSession(i: number): Promise<void> {
  const session = await hope.stt.createStreamSession({ sampleRate: 16000, ...(process.env.HOPE_STT_AGENT_SLUG ? { agentSlug: process.env.HOPE_STT_AGENT_SLUG } : {}) } as any);
  const r: Rec = { sessionId: session.sessionId, startedAt: Date.now(), framesSent: 0, framesQueued: 0, maxAck: 0, ackCount: 0, lastAckAt: 0, resumes: [], closes: [], errors: [], readyCount: 0, finished: false };
  recs.set(session.sessionId, r);
  const socket = hope.stt.socket(session, { autoResume: true, maxResumeAttempts: Number(a['max-resume']), resumeDelayMs: Number(a['resume-delay-ms']) });
  const backlog: Uint8Array[] = [];
  r.gate = true;
  const flush = () => { if (GATED && !r.gate) return; while (backlog.length) { try { socket.sendPcm16(backlog[0]!); backlog.shift(); r.framesSent++; } catch { return; } } };
  socket.on('resumed', () => { r.resumes.push(Date.now()); r.gate = true; flush(); });
  // TASK-1184 W8 E1: the SDK's own close event (an ack-stall close is LOCAL, code 4504; the raw socket may report 1006)
  (socket as any).on('close', (e: any) => { (r.sdkCloses ??= []).push({ t: Date.now(), code: e?.code, resuming: e?.resuming }); });
  socket.on('ready', () => flush());
  if (LOG_FINALS) {
    r.finals = [];
    socket.on('transcript', (t: any) => {
      if (!t?.isFinal) return;
      r.finals!.push({ seq: t.seq, startTime: t.startTime, endTime: t.endTime, atMs: Date.now() - (r.firstFrameAt ?? Date.now()), chars: String(t.text ?? '').length, type: t.resultType ?? t.type });
    });
  }
  // r9 (F-E6-13 fix): AUDIO_REPLAY_LOST is an error event with a `code`; counted apart from the capped `errors` list
  socket.on('error', (e: any) => { if (e?.code === 'AUDIO_REPLAY_LOST') (r.replayLost ??= []).push({ t: Date.now(), message: String(e?.message ?? '').slice(0, 200) }); if (r.errors.length < 20) r.errors.push(`${Date.now()} ${e?.code ? e.code + ' ' : ''}${String(e?.message ?? e).slice(0, 160)}`); });
  await socket.connect();
  const t0 = Date.now(); r.firstFrameAt = t0; r.uaT0 = t0; r.ua = []; r.bl = [];
  const sampler = setInterval(() => { const u = Math.max(0, r.framesSent - r.maxAck); r.ua!.push(u); r.bl!.push(backlog.length); if (!r.unackedPeak || u > r.unackedPeak.n) r.unackedPeak = { n: u, t: Date.now() }; }, 1000);
  let k = (i * 7919) % Math.max(1, Math.floor(pcm.length / FRAME_BYTES) - 1);
  for (let n = 0; Date.now() - t0 < DUR; n++) {
    const due = t0 + n * FRAME_MS; const wait = due - Date.now(); if (wait > 0) await new Promise((res) => setTimeout(res, wait));
    const off = (k++ % Math.floor(pcm.length / FRAME_BYTES)) * FRAME_BYTES;
    backlog.push(new Uint8Array(pcm.subarray(off, off + FRAME_BYTES))); r.framesQueued++; flush();
  }
  for (let w = 0; backlog.length && w < 600; w++) { await new Promise((res) => setTimeout(res, 100)); flush(); }
  // Keep the session (and its Redis stream) alive while the verifier reads it: the stream is deleted at session end.
  if (HOLD > 0) await new Promise((res) => setTimeout(res, HOLD));
  try { await socket.finalize(); } catch (e) { r.errors.push(`finalize ${String(e).slice(0, 120)}`); }
  try { await Promise.race([socket.waitForClosed(), new Promise((res) => setTimeout(res, 120000))]); } catch { /* recorded via close */ }
  clearInterval(sampler); r.finished = true; r.finishedAt = Date.now();
}

const out = a.out!; mkdirSync(out, { recursive: true });
const dump = () => writeFileSync(`${out}/probe.json`, JSON.stringify({ n: N, durationMs: DUR, frameMs: FRAME_MS, sessions: [...recs.values()] }, (k, v) => (k === 'rawSeen' ? undefined : v), 1));
const timer = setInterval(dump, 5000);
const runs: Promise<void>[] = [];
for (let i = 0; i < N; i++) { runs.push(runSession(i).catch((e) => { console.error('session', i, String(e).slice(0, 200)); })); await new Promise((res) => setTimeout(res, STAGGER)); }
await Promise.all(runs); clearInterval(timer); dump();
const s = [...recs.values()];
console.log(`sessions ${s.length} finished ${s.filter((x) => x.finished).length} framesSent ${s.reduce((t, x) => t + x.framesSent, 0)} resumes ${s.reduce((t, x) => t + x.resumes.length, 0)} unackedAtEnd ${s.reduce((t, x) => t + Math.max(0, x.framesSent - x.maxAck), 0)}`);
process.exit(0);
