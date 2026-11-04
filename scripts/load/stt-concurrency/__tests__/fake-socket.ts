/** A fake `RealtimeSttSocket` plus session API: every behaviour the driver must survive, on fake timers. */
import type { OpenedSession, SessionApi, SttSocketPort, TransportProbe } from '../session';

export interface FakeFinal {
  /** Session-relative seconds, as the gateway reports them. */
  endTime: number;
  /** Delay after `stop`. */
  delayMs: number;
  text?: string;
}

export interface FakeBehaviour {
  /** Drop the transport after this many frames were sent. */
  dropAfterFrames?: number;
  dropCode?: number;
  dropReason?: string;
  /** Emit a BRIDGE_ERROR for each of these frame indexes. */
  bridgeErrorFrames?: number[];
  /** Finals sent during the tail. Default: one at the last frame. */
  finals?: FakeFinal[];
  /** A live final, emitted 200 ms after this frame is sent. */
  liveFinalAtFrame?: { frame: number; endTime: number; text?: string };
  /** A partial, emitted 30 ms after this frame is sent. */
  partialAtFrame?: { frame: number; endTime: number };
  neverReady?: boolean;
  noTerminalStatus?: boolean;
  connectError?: Error;
  /** Called on each frame index, for tests that interrupt a run mid-stream. */
  onFrame?: (index: number) => void;
  createError?: unknown;
  removeError?: Error;
  /** How long the socket takes to report its close. */
  closeDelayMs?: number;
}

type Listener = (payload: never) => void;

export class FakeSocket {
  framesSent = 0;
  stopSent = 0;
  closeCalls = 0;
  private live = false;
  private closeCode: number | undefined;
  private closeReason: string | undefined;
  private forced = false;
  private readonly listeners = new Map<string, Set<Listener>>();

  constructor(private readonly behaviour: FakeBehaviour) {}

  on(event: string, listener: Listener): () => void {
    const set = this.listeners.get(event) ?? new Set<Listener>();
    set.add(listener);
    this.listeners.set(event, set);
    return () => set.delete(listener);
  }

  emit(event: string, payload: unknown): void {
    for (const listener of [...(this.listeners.get(event) ?? [])]) (listener as (p: unknown) => void)(payload);
  }

  async connect(): Promise<void> {
    if (this.behaviour.connectError) throw this.behaviour.connectError;
    this.live = true;
    if (!this.behaviour.neverReady) setTimeout(() => this.emit('ready', { type: 'ready', sessionId: 'x' }), 5);
  }

  sendPcm16(): void {
    if (!this.live) throw new Error('not connected');
    const index = this.framesSent;
    this.framesSent += 1;
    this.behaviour.onFrame?.(index);
    if (this.behaviour.bridgeErrorFrames?.includes(index)) {
      setTimeout(() => this.emit('error', { type: 'error', code: 'BRIDGE_ERROR', message: 'Failed to forward audio frame' }), 1);
    }
    const partial = this.behaviour.partialAtFrame;
    if (partial?.frame === index) this.transcript(partial.endTime, false, 'partial words', 30);
    const final = this.behaviour.liveFinalAtFrame;
    if (final?.frame === index) this.transcript(final.endTime, true, final.text ?? 'final words', 200);
    if (this.behaviour.dropAfterFrames === this.framesSent) this.drop();
  }

  private transcript(endTime: number, isFinal: boolean, text: string, delayMs: number): void {
    setTimeout(() => this.emit('transcript', { type: 'transcript', text, startTime: 0, endTime, isFinal }), delayMs);
  }

  drop(): void {
    this.live = false;
    this.closeCode = this.behaviour.dropCode ?? 1006;
    this.closeReason = this.behaviour.dropReason ?? '';
    this.emit('close', { code: this.closeCode, requested: false, resuming: false, takenOver: false });
  }

  finalize(timeoutMs = 5000): Promise<void> {
    if (!this.live) throw new Error('not connected');
    this.stopSent += 1;
    return new Promise((resolve) => {
      const finals = this.behaviour.finals ?? [{ endTime: (this.framesSent * 80) / 1000, delayMs: 300 }];
      for (const final of finals) this.transcript(final.endTime, true, final.text ?? 'tail words', final.delayMs);
      const last = Math.max(0, ...finals.map((f) => f.delayMs));
      if (this.behaviour.noTerminalStatus) {
        setTimeout(resolve, timeoutMs);
        return;
      }
      setTimeout(() => {
        this.emit('status', { type: 'status', status: 'finalizing' });
        this.emit('status', { type: 'status', status: 'closed' });
        resolve();
      }, last + 10);
    });
  }

  close(): void {
    this.closeCalls += 1;
    if (!this.live) return;
    this.live = false;
    this.closeCode = 1000;
    this.closeReason = 'Session closed by client';
    const report = () => this.emit('close', { code: 1000, requested: true, resuming: false, takenOver: false });
    if (this.behaviour.closeDelayMs === undefined) report();
    else setTimeout(report, this.behaviour.closeDelayMs);
  }

  async waitForClosed(timeoutMs = 5000): Promise<{ code?: number; requested: boolean; resuming: boolean; takenOver: boolean }> {
    const delay = Math.min(this.behaviour.closeDelayMs ?? 0, timeoutMs);
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
    return { code: this.closeCode, requested: true, resuming: false, takenOver: false };
  }

  probe(): TransportProbe {
    return {
      closeCode: () => this.closeCode,
      closeReason: () => this.closeReason,
      bufferedBytes: () => 0,
      forceClose: () => {
        this.forced = true;
      },
    };
  }

  get wasForced(): boolean {
    return this.forced;
  }

  /** True when the socket has nothing left open. */
  get ended(): boolean {
    return !this.live;
  }
}

export class FakeApi implements SessionApi {
  readonly sockets: FakeSocket[] = [];
  readonly removed: string[] = [];
  readonly opened: number[] = [];

  constructor(private readonly behaviourFor: (index: number) => FakeBehaviour = () => ({})) {}

  async open(index: number): Promise<OpenedSession> {
    const behaviour = this.behaviourFor(index);
    if (behaviour.createError) throw behaviour.createError;
    const socket = new FakeSocket(behaviour);
    this.sockets.push(socket);
    this.opened.push(index);
    return {
      sessionId: `session-${index}`,
      socket: socket as unknown as SttSocketPort,
      probe: socket.probe(),
      agentSlug: 'asr-under-test',
      activeEngine: 'primary',
      maxConcurrent: 500,
    };
  }

  async remove(sessionId: string): Promise<void> {
    const behaviour = this.behaviourFor(Number(sessionId.split('-')[1]));
    if (behaviour.removeError) throw behaviour.removeError;
    this.removed.push(sessionId);
  }
}
