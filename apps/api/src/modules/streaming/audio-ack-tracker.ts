/**
 * TASK-1184 W2 (OD-10) — which of a session's audio frames are DURABLE in Redis.
 *
 * The gateway forwards audio with un-awaited XADDs on one writer connection, so writes resolve in
 * submission order. `ackedSeq` is the highest seq such that every frame forwarded at or below it
 * has a resolved XADD; it is what `{type:'audio_ack', seq}` reports and what the client trims its
 * replay ring to. A failed write starts a new GENERATION: nothing submitted before it can advance
 * the ack any more (the client replays it), so a late success from the old generation never
 * acknowledges a frame that sits behind a hole.
 *
 * TASK-1184 W2b (§5.3) — WRITTEN is not DURABLE. `writtenSeq` is the contiguous resolved-XADD cursor
 * above; `ackedSeq` is what the client may trim to. Ungated (durability level `none`) they move
 * together, as in W2. Gated (`local` / `replica`) only {@link AudioAckTracker.confirmDurable} moves
 * the ack, with the `writtenSeq` the gateway read when it issued a `WAITAOF` that came back met.
 *
 * TASK-1184 W2d (E-4 §6.1) — `writtenSeq` advances only over CONTIGUOUS seqs. A write that
 * resolves ahead of a hole (a frame numbered past seqs that were never written) is remembered in
 * `writtenAhead` and absorbed once the hole fills; it never carries the cursor, and so the ack,
 * over seqs whose XADD did not resolve. E-4 lost acked audio exactly that way (461 → 573).
 *
 * Bounded by construction: `inFlightBytes` is the un-acked audio this session holds in the
 * writer's queue, and the gateway sheds the session before it passes the governed cap.
 */

import { sttGatewayAudioInFlightBytes, sttGatewayAudioWritesInFlight } from '@arcaai/applications';

/** One submitted write. Opaque to the caller; hand it back to {@link AudioAckTracker.settle}. */
export interface PendingAudioWrite {
  readonly seq: number;
  readonly bytes: number;
  readonly generation: number;
  done: boolean;
}

export class AudioAckTracker {
  /** Highest seq the client may trim to: written AND, when gated, confirmed by `WAITAOF`. */
  ackedSeq: number;
  /** Highest seq with every forwarded frame at or below it written (its XADD resolved). */
  writtenSeq: number;
  /** The last `ackedSeq` sent on the CURRENT socket. */
  ackSentSeq: number;
  /** Highest seq ever forwarded: a frame at or below it is a replay (no audio-clock advance). */
  highestForwardedSeq: number;
  /** Bytes submitted in the current generation and not yet resolved. */
  inFlightBytes = 0;
  /** The current socket was shed: its remaining frames are discarded until a reconnect. */
  shed = false;

  private pending: PendingAudioWrite[] = [];
  /** Seqs written (XADD resolved) above `writtenSeq + 1`, waiting for the hole below them to fill. */
  private writtenAhead = new Set<number>();
  private generation = 0;
  private idleWaiters: Array<() => void> = [];
  /** W8 E3 — when each NEW (non-replay) frame above `ackedSeq` was forwarded; trimmed lazily on read. */
  private forwardedAt: Array<{ seq: number; at: number }> = [];
  private readonly now: () => number;

  /** W2b — true while the durability level is not `none`: only a confirmed wait moves the ack. */
  private gated: boolean;

  constructor(ackedSeq = 0, highestForwardedSeq = ackedSeq, gated = false, now: () => number = () => performance.now()) {
    this.now = now;
    this.ackedSeq = ackedSeq;
    this.writtenSeq = ackedSeq;
    this.gated = gated;
    this.ackSentSeq = ackedSeq;
    this.highestForwardedSeq = Math.max(highestForwardedSeq, ackedSeq);
  }

  /** A frame at or below the written seq needs no second write (a later `WAITAOF` covers it). */
  isWritten(seq: number): boolean {
    return seq <= this.writtenSeq || this.writtenAhead.has(seq);
  }

  /** Written audio no `WAITAOF` has confirmed yet. */
  get hasUnconfirmed(): boolean {
    return this.writtenSeq > this.ackedSeq;
  }

  /**
   * TASK-1184 W10a (E-6 F-E6-1) — written audio no `WAITAOF` has proven: above the ack, or resolved
   * above a hole ({@link isWritten} skips both on a replay). After a writer reconnect every one of
   * them may be gone with the old primary.
   */
  get hasUnproven(): boolean {
    return this.writtenSeq > this.ackedSeq || this.writtenAhead.size > 0;
  }

  /** Follow the durability level. Ungating promotes everything written to acked. */
  setGated(gated: boolean): void {
    this.gated = gated;
    if (!gated && this.writtenSeq > this.ackedSeq) this.ackedSeq = this.writtenSeq;
  }

  /**
   * A `WAITAOF` issued when `writtenSeq` was `seq` came back met: everything up to `seq` is
   * durable. Never backwards, never past what is written.
   */
  confirmDurable(seq: number): void {
    const target = Math.min(seq, this.writtenSeq);
    if (target > this.ackedSeq) this.ackedSeq = target;
  }

  /**
   * The writer reconnected: writes it resolved on the old connection can no longer be confirmed
   * (a fresh connection's `WAITAOF` vouches only for its own writes, and after a failover they may
   * be gone). Forget them and every pending write — like a failed write, a new generation — so the
   * client's replay is written again. `highestForwardedSeq` stays: a replay is still a replay.
   */
  forgetUnconfirmed(): void {
    this.writtenSeq = this.ackedSeq;
    this.writtenAhead.clear();
    this.generation++;
    this.dropPending();
    this.notifyIdle();
  }

  /**
   * W2d — an accepted `resume.audioFromSeq`: the client holds NOTHING below it (some pod acked it,
   * or its ring overflowed and it knows), so no replay will ever fill a hole there. The cursor may
   * stand just below it — otherwise one such hole would stall the session's ack for good. Never
   * backwards; a hole AT or above `audioFromSeq` still blocks the cursor until the replay fills it.
   *
   * TASK-1184 W10a (E-6 F-E6-4) — returns how many seqs the cursor passed WITHOUT a write here: the
   * ack will cover them on the client's word alone. The caller counts them, so a client that drops
   * audio (an SDK that lost its pre-`ready` head, a replay ring that overflowed) is visible.
   */
  resumeFrom(audioFromSeq: number): number {
    if (audioFromSeq - 1 <= this.writtenSeq) return 0;
    let unwritten = 0;
    for (let seq = this.writtenSeq + 1; seq < audioFromSeq; seq++) if (!this.writtenAhead.has(seq)) unwritten++;
    this.writtenSeq = audioFromSeq - 1;
    for (const seq of this.writtenAhead) if (seq <= this.writtenSeq) this.writtenAhead.delete(seq);
    this.absorbWrittenAhead();
    if (!this.gated && this.writtenSeq > this.ackedSeq) this.ackedSeq = this.writtenSeq;
    return unwritten;
  }

  /** Would submitting `bytes` more take this session past `capBytes` of un-acked audio? */
  wouldExceed(bytes: number, capBytes: number): boolean {
    return this.inFlightBytes + bytes > capBytes;
  }

  /** Writes of the current generation still awaiting Redis. */
  get pendingCount(): number {
    return this.pending.length;
  }

  submit(seq: number, bytes: number): PendingAudioWrite {
    const entry: PendingAudioWrite = { seq, bytes, generation: this.generation, done: false };
    this.pending.push(entry);
    this.inFlightBytes += bytes;
    sttGatewayAudioWritesInFlight.inc();
    sttGatewayAudioInFlightBytes.inc(bytes);
    if (seq > this.highestForwardedSeq) {
      this.highestForwardedSeq = seq;
      this.forwardedAt.push({ seq, at: this.now() });
    }
    return entry;
  }

  /**
   * Record a write's outcome. Returns `true` when it belonged to the current generation (a
   * failure then needs the caller to shed), `false` for a stale outcome the tracker ignored.
   */
  settle(entry: PendingAudioWrite, ok: boolean): boolean {
    if (entry.generation !== this.generation) return false;
    if (!ok) {
      this.generation++;
      this.dropPending();
      this.notifyIdle();
      return true;
    }
    entry.done = true;
    this.inFlightBytes -= entry.bytes;
    sttGatewayAudioWritesInFlight.dec();
    sttGatewayAudioInFlightBytes.dec(entry.bytes);
    while (this.pending.length > 0 && this.pending[0]!.done) {
      const head = this.pending.shift()!;
      // Contiguous only: a seq above a hole waits in `writtenAhead`; a replay at or below the
      // cursor changes nothing.
      if (head.seq === this.writtenSeq + 1) {
        this.writtenSeq = head.seq;
        this.absorbWrittenAhead();
      } else if (head.seq > this.writtenSeq + 1) {
        this.writtenAhead.add(head.seq);
      }
    }
    if (!this.gated && this.writtenSeq > this.ackedSeq) this.ackedSeq = this.writtenSeq;
    if (this.pending.length === 0) this.notifyIdle();
    return true;
  }

  /** W8 E3 — forwarded frames the client still holds: highestForwardedSeq - ackedSeq. */
  unackedFrames(): number {
    return Math.max(0, this.highestForwardedSeq - this.ackedSeq);
  }

  /** W8 E3 — seconds since the OLDEST forwarded frame above `ackedSeq` was forwarded; 0 when none. */
  ackLagSeconds(): number {
    let drop = 0;
    while (drop < this.forwardedAt.length && this.forwardedAt[drop]!.seq <= this.ackedSeq) drop++;
    if (drop > 0) this.forwardedAt.splice(0, drop);
    const oldest = this.forwardedAt[0];
    return oldest ? Math.max(0, (this.now() - oldest.at) / 1000) : 0;
  }

  /** The seq to announce now, or `null` when nothing new became durable since the last ack. */
  takeAck(): number | null {
    if (this.ackedSeq <= this.ackSentSeq) return null;
    this.ackSentSeq = this.ackedSeq;
    return this.ackedSeq;
  }

  /** Resolves once every write of the current generation has settled (the drain's flush). */
  whenIdle(): Promise<void> {
    if (this.pending.length === 0) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  /** Forget the current generation's pending writes and take them out of the in-flight gauges. */
  private dropPending(): void {
    const undone = this.pending.filter((entry) => !entry.done).length;
    sttGatewayAudioWritesInFlight.dec(undone);
    sttGatewayAudioInFlightBytes.dec(this.inFlightBytes);
    this.pending = [];
    this.inFlightBytes = 0;
  }

  private absorbWrittenAhead(): void {
    while (this.writtenAhead.delete(this.writtenSeq + 1)) this.writtenSeq++;
  }

  private notifyIdle(): void {
    const waiters = this.idleWaiters;
    this.idleWaiters = [];
    for (const resolve of waiters) resolve();
  }
}
