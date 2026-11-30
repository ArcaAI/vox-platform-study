/**
 * TASK-1184 W3 — an in-memory `ISttSessionStateStore` with the SAME semantics as the Lua in
 * `SttSessionStateStore` (pinned against a real Redis by `stt-session-state.store.redis.test.ts`):
 * a claim bumps the epoch and returns what the previous owner left, a different user is refused,
 * and every owner write is a compare-and-set on the epoch. Shared by two gateway instances, it
 * stands in for the one Redis two pods share.
 */
import type { ISttSessionStateStore, SttSessionClaim, StoredResultEntry } from '@arcaai/applications';

interface Row {
  epoch: number;
  owner: string;
  userId: string;
  tenantId: string | null;
  resultSeq: number;
  audioAckSeq: number;
  highestForwardedSeq: number;
  graceDeadlineMs?: number;
  ring: StoredResultEntry[];
}

export class FakeSessionStateStore implements ISttSessionStateStore {
  readonly enabled = true;
  readonly rows = new Map<string, Row>();
  readonly calls: Array<{ op: string; sessionId: string; epoch?: number; ok?: boolean }> = [];

  async claim(input: { sessionId: string; owner: string; userId: string; tenantId: string | null; ttlMs: number }): Promise<SttSessionClaim> {
    const prior = this.rows.get(input.sessionId);
    if (prior && prior.userId !== input.userId) return { outcome: 'not-owner' };
    const epoch = (prior?.epoch ?? 0) + 1;
    const snapshot = prior
      ? {
          priorEpoch: prior.epoch,
          priorOwner: prior.owner,
          resultSeq: prior.resultSeq,
          audioAckSeq: prior.audioAckSeq,
          highestForwardedSeq: prior.highestForwardedSeq,
          ...(prior.graceDeadlineMs ? { graceDeadlineMs: prior.graceDeadlineMs } : {}),
          ring: prior.ring.map((e) => structuredClone(e)),
        }
      : null;
    this.rows.set(input.sessionId, {
      ...(prior ?? { resultSeq: 0, audioAckSeq: 0, highestForwardedSeq: 0, ring: [] }),
      epoch,
      owner: input.owner,
      userId: input.userId,
      tenantId: input.tenantId,
      graceDeadlineMs: undefined,
    });
    this.calls.push({ op: 'claim', sessionId: input.sessionId, epoch });
    return { outcome: 'claimed', epoch, snapshot };
  }

  private fenced(op: string, sessionId: string, epoch: number, apply: (row: Row) => void): boolean {
    const row = this.rows.get(sessionId);
    const ok = row !== undefined && row.epoch === epoch;
    if (ok) apply(row);
    this.calls.push({ op, sessionId, epoch, ok });
    return ok;
  }

  async appendResult(sessionId: string, epoch: number, entry: StoredResultEntry, ringMax: number): Promise<boolean> {
    return this.fenced('append', sessionId, epoch, (row) => {
      row.ring.push(structuredClone(entry));
      if (row.ring.length > ringMax) row.ring.splice(0, row.ring.length - ringMax);
      row.resultSeq = entry.seq;
    });
  }

  async setAudioProgress(sessionId: string, epoch: number, audioAckSeq: number, highestForwardedSeq: number): Promise<boolean> {
    return this.fenced('progress', sessionId, epoch, (row) => {
      row.audioAckSeq = audioAckSeq;
      row.highestForwardedSeq = highestForwardedSeq;
    });
  }

  async renew(sessionId: string, epoch: number): Promise<boolean> {
    return this.fenced('renew', sessionId, epoch, () => {});
  }

  async markGrace(sessionId: string, epoch: number, graceDeadlineMs: number): Promise<boolean> {
    return this.fenced('grace', sessionId, epoch, (row) => {
      row.graceDeadlineMs = graceDeadlineMs;
    });
  }

  async release(sessionId: string, epoch: number): Promise<boolean> {
    return this.fenced('release', sessionId, epoch, (row) => {
      row.owner = '';
    });
  }

  async remove(sessionId: string, epoch: number): Promise<boolean> {
    const ok = this.fenced('remove', sessionId, epoch, () => {});
    if (ok) this.rows.delete(sessionId);
    return ok;
  }
}
