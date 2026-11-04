/** One realtime session, from create to teardown. Every exit path ends the session on the server. */
import type { RealtimeSttSocket } from '../../../packages/vox-node/dist/index.mjs';
import { scrub } from './scrub';
import { frameDueMs } from './wav';

export type SttSocketPort = Pick<RealtimeSttSocket, 'on' | 'connect' | 'sendPcm16' | 'finalize' | 'close' | 'waitForClosed'>;

export interface TransportProbe {
  closeCode(): number | undefined;
  closeReason(): string | undefined;
  bufferedBytes(): number;
  forceClose(): void;
}

export interface OpenedSession {
  sessionId: string;
  socket: SttSocketPort;
  probe: TransportProbe;
  agentSlug?: string;
  activeEngine?: string;
  maxConcurrent?: number;
}

export interface SessionApi {
  open(index: number): Promise<OpenedSession>;
  remove(sessionId: string): Promise<void>;
}

export interface SessionPlan {
  index: number;
  frames: readonly Uint8Array[];
  frameMs: number;
  connectTimeoutMs: number;
  readyTimeoutMs: number;
  finalizeTimeoutMs: number;
  closeTimeoutMs: number;
}

export type SessionOutcome = 'running' | 'completed' | 'lost' | 'not-started' | 'aborted';
export type SessionTeardown = 'pending' | 'none' | 'clean' | 'removed' | 'remove-failed' | 'incomplete';

export interface SessionRecord {
  index: number;
  sessionId: string | null;
  outcome: SessionOutcome;
  /** Why it was lost, not started or aborted. */
  reason: string | null;
  /** Scrubbed failure text, when there was one. Never transcript text. */
  detail: string | null;
  agentSlug: string | null;
  activeEngine: string | null;
  maxConcurrent: number | null;
  createMs: number | null;
  /** WebSocket handshake. Set means the session started. */
  connectMs: number | null;
  /** Handshake done to the gateway's `ready` frame. */
  readyMs: number | null;
  framesPlanned: number;
  framesSent: number;
  /**
   * Every planned frame was sent, no send threw, and the gateway reported no failed forward (`BRIDGE_ERROR`). The
   * gateway does not acknowledge frames, so these are the only rejections a client can see.
   */
  allFramesAccepted: boolean;
  sendFailures: number;
  /** Largest send buffer seen. Growth means the gateway is not reading as fast as audio arrives. */
  maxBufferedBytes: number;
  /** First frame due to last frame sent. */
  audioMs: number | null;
  closeCode: number | null;
  closeReason: string | null;
  /** True when this driver asked for the close. */
  closeRequested: boolean | null;
  /** Negative when the last final arrived before the audio ended. */
  endOfAudioToLastFinalMs: number | null;
  finalCount: number;
  partialCount: number;
  errorFrames: Record<string, number>;
  statusFrames: Record<string, number>;
  gaps: Record<string, number>;
  droppedPartials: number;
  teardown: SessionTeardown;
}

export interface SessionSamples {
  /** Per final: received, less the send time of the frame that carried its `endTime`. */
  eouToFinalMs: number[];
  /** The same, per partial. */
  partialLatencyMs: number[];
  /** Per frame: how late this driver sent it. */
  pacingLagMs: number[];
}

export interface SessionState {
  record: SessionRecord;
  samples: SessionSamples;
}

export function createSessionState(plan: SessionPlan): SessionState {
  return {
    record: {
      index: plan.index,
      sessionId: null,
      outcome: 'running',
      reason: null,
      detail: null,
      agentSlug: null,
      activeEngine: null,
      maxConcurrent: null,
      createMs: null,
      connectMs: null,
      readyMs: null,
      framesPlanned: plan.frames.length,
      framesSent: 0,
      allFramesAccepted: false,
      sendFailures: 0,
      maxBufferedBytes: 0,
      audioMs: null,
      closeCode: null,
      closeReason: null,
      closeRequested: null,
      endOfAudioToLastFinalMs: null,
      finalCount: 0,
      partialCount: 0,
      errorFrames: {},
      statusFrames: {},
      gaps: {},
      droppedPartials: 0,
      teardown: 'none',
    },
    samples: { eouToFinalMs: [], partialLatencyMs: [], pacingLagMs: [] },
  };
}

type Settled = 'settled' | 'timeout' | 'aborted';

/** The first of: any promise settling, `timeoutMs` passing, the signal aborting. Leaves no timer or listener behind. */
export function settleOn(promises: readonly Promise<unknown>[], timeoutMs: number, signal: AbortSignal): Promise<Settled> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve('aborted');
      return;
    }
    const finish = (result: Settled) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      resolve(result);
    };
    const onAbort = () => finish('aborted');
    const timer = setTimeout(() => finish('timeout'), timeoutMs);
    signal.addEventListener('abort', onAbort, { once: true });
    for (const promise of promises) {
      promise.then(
        () => finish('settled'),
        () => finish('settled'),
      );
    }
  });
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** The transport's close, as the SDK reported it. */
interface Closure {
  seen: boolean;
  promise: Promise<void>;
  resolve: () => void;
}

const bump = (counts: Record<string, number>, key: string) => {
  counts[key] = (counts[key] ?? 0) + 1;
};

function failureText(error: unknown): string {
  const { code, message } = error as { code?: unknown; message?: unknown };
  const text = [typeof code === 'string' ? code : '', typeof message === 'string' ? message : String(error)].filter(Boolean).join(': ');
  return scrub(text).slice(0, 200);
}

function createFailureReason(error: unknown): string {
  const { status } = error as { status?: unknown };
  return typeof status === 'number' ? `create-http-${status}` : 'create-failed';
}

/** Index of the frame holding the audio that ends at `endSec`. Rounded so float noise cannot move it across a frame. */
function frameCarrying(endSec: number, frameMs: number): number {
  return Math.max(0, Math.ceil(Number(((endSec * 1000) / frameMs).toFixed(6))) - 1);
}

/** Drive one session. Never rejects: whatever goes wrong ends up on the record. */
export async function runSession(state: SessionState, plan: SessionPlan, api: SessionApi, signal: AbortSignal): Promise<void> {
  const { record } = state;
  if (signal.aborted) {
    record.outcome = 'not-started';
    record.reason = String(signal.reason);
    return;
  }

  // Create is deliberately not cancelled on abort. A create the server has already honoured but the client gave up on
  // would leave a session with an id nobody knows. It is bounded by the client's request timeout instead.
  record.teardown = 'pending';
  const createdAt = performance.now();
  let opened: OpenedSession;
  try {
    opened = await api.open(plan.index);
  } catch (error) {
    record.outcome = 'not-started';
    record.reason = createFailureReason(error);
    record.detail = failureText(error);
    record.teardown = 'none';
    return;
  }
  record.createMs = performance.now() - createdAt;
  record.sessionId = opened.sessionId;
  record.agentSlug = opened.agentSlug ?? null;
  record.activeEngine = opened.activeEngine ?? null;
  record.maxConcurrent = opened.maxConcurrent ?? null;

  const closure: Closure = { seen: false, ...deferred() };
  try {
    await drive(state, plan, opened, signal, closure);
  } catch (error) {
    record.outcome = signal.aborted ? 'aborted' : 'lost';
    record.reason = signal.aborted ? String(signal.reason) : 'driver-error';
    record.detail = failureText(error);
  }
  await teardown(state, plan, opened, api, closure);
}

async function drive(state: SessionState, plan: SessionPlan, opened: OpenedSession, signal: AbortSignal, closure: Closure): Promise<void> {
  const { record, samples } = state;
  const { socket, probe } = opened;
  const ready = deferred();
  const terminal = deferred();
  let terminalSeen = false;
  let bridgeErrors = 0;
  let lastFinalAt: number | null = null;
  const sentAt: number[] = [];

  socket.on('ready', () => ready.resolve());
  socket.on('transcript', (transcript) => {
    if (transcript.resultType === 'gloss' || (transcript as { type?: string }).type === 'gloss') return;
    const now = performance.now();
    const latencies = transcript.isFinal ? samples.eouToFinalMs : samples.partialLatencyMs;
    if (transcript.isFinal) {
      record.finalCount += 1;
      lastFinalAt = now;
    } else {
      record.partialCount += 1;
    }
    const sent = sentAt[Math.min(frameCarrying(transcript.endTime, plan.frameMs), sentAt.length - 1)];
    if (sent !== undefined && Number.isFinite(transcript.endTime)) latencies.push(now - sent);
  });
  socket.on('status', (status) => {
    bump(record.statusFrames, status.status);
    if (status.status === 'closed' || status.status === 'cancelled') {
      terminalSeen = true;
      terminal.resolve();
    }
  });
  socket.on('error', (error) => {
    const code =
      error instanceof Error
        ? 'transport-error'
        : ((error as { code?: string; type?: string }).code ?? (error as { type?: string }).type ?? 'unknown');
    bump(record.errorFrames, code);
    if (code === 'BRIDGE_ERROR') bridgeErrors += 1;
  });
  socket.on('gap', (gap) => {
    bump(record.gaps, gap.reason);
    record.droppedPartials += gap.droppedPartials ?? 0;
  });
  socket.on('close', (event) => {
    if (closure.seen) return;
    closure.seen = true;
    record.closeCode = event.code ?? probe.closeCode() ?? null;
    record.closeReason = probe.closeReason() ?? null;
    record.closeRequested = event.requested;
    closure.resolve();
  });

  const end = (outcome: SessionOutcome, reason: string | null) => {
    record.outcome = outcome;
    record.reason = reason;
    record.allFramesAccepted = record.framesSent === record.framesPlanned && record.sendFailures === 0 && bridgeErrors === 0;
  };
  const endAborted = () => end('aborted', String(signal.reason));

  // ── Handshake, bounded: the SDK's connect() has no timeout of its own. ─────────────────────────────────────────
  const connectStartedAt = performance.now();
  let connectError: unknown;
  let connected = false;
  const connecting = socket.connect().then(
    () => {
      connected = true;
    },
    (error: unknown) => {
      connectError = error;
    },
  );
  const handshake = await settleOn([connecting], plan.connectTimeoutMs, signal);
  if (handshake === 'aborted') return endAborted();
  if (!connected) {
    record.outcome = 'not-started';
    record.reason = handshake === 'timeout' ? 'connect-timeout' : 'connect-failed';
    record.detail = connectError === undefined ? null : failureText(connectError);
    return;
  }
  const connectedAt = performance.now();
  record.connectMs = connectedAt - connectStartedAt;

  // ── Audio before `ready` is produced with nothing listening, so wait for it. ───────────────────────────────────
  const readiness = await settleOn([ready.promise, closure.promise], plan.readyTimeoutMs, signal);
  if (readiness === 'aborted') return endAborted();
  if (closure.seen) return end('lost', 'closed-before-ready');
  if (readiness === 'timeout') return end('lost', 'no-ready');
  const streamStart = performance.now();
  record.readyMs = streamStart - connectedAt;

  // ── Replay at real time, on an absolute schedule so a late frame does not move the ones after it. ──────────────
  for (const [index, frame] of plan.frames.entries()) {
    const due = streamStart + frameDueMs(index, plan.frameMs);
    const wait = due - performance.now();
    if (wait > 0) await settleOn([closure.promise, terminal.promise], wait, signal);
    if (signal.aborted) return endAborted();
    if (closure.seen || terminalSeen) return end('lost', 'closed-mid-stream');
    const now = performance.now();
    try {
      socket.sendPcm16(frame);
    } catch (error) {
      record.sendFailures += 1;
      record.detail = failureText(error);
      return end('lost', 'send-failed');
    }
    sentAt.push(now);
    record.framesSent += 1;
    samples.pacingLagMs.push(Math.max(0, now - due));
    record.maxBufferedBytes = Math.max(record.maxBufferedBytes, probe.bufferedBytes());
    if (signal.aborted) return endAborted();
  }
  const audioEndedAt = performance.now();
  record.audioMs = audioEndedAt - streamStart;
  if (closure.seen || terminalSeen) return end('lost', 'closed-mid-stream');

  // ── The tail. finalize() resolves on a timeout too, so what actually happened is read from the events. ─────────
  const tail = await settleOn([socket.finalize(plan.finalizeTimeoutMs), closure.promise, terminal.promise], plan.finalizeTimeoutMs, signal);
  if (lastFinalAt !== null) record.endOfAudioToLastFinalMs = lastFinalAt - audioEndedAt;
  if (tail === 'aborted') return endAborted();
  if (!terminalSeen) return end('lost', closure.seen ? 'closed-during-tail' : 'no-terminal-status');
  if (record.finalCount === 0) return end('lost', 'no-finals');
  return end('completed', null);
}

/** Close the socket, then make sure the server has let go. Only a clean, completed session skips the delete. */
async function teardown(state: SessionState, plan: SessionPlan, opened: OpenedSession, api: SessionApi, closure: Closure): Promise<void> {
  const { record } = state;
  const { socket, probe } = opened;
  try {
    socket.close();
    const event = await socket.waitForClosed(plan.closeTimeoutMs);
    if (!closure.seen) {
      probe.forceClose();
      record.closeCode = record.closeCode ?? event.code ?? probe.closeCode() ?? null;
      record.closeReason = record.closeReason ?? probe.closeReason() ?? null;
    }
  } catch (error) {
    probe.forceClose();
    record.detail = record.detail ?? failureText(error);
  }

  if (record.outcome === 'completed' && closure.seen) {
    record.teardown = 'clean';
    return;
  }
  try {
    await api.remove(opened.sessionId);
    record.teardown = 'removed';
  } catch (error) {
    record.teardown = 'remove-failed';
    record.detail = record.detail ?? failureText(error);
  }
}
