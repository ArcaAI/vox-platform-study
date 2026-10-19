/**
 * TASK-1079 r10 (#7) — the note composer's view of the fact-ledger queue: whether an encounter's
 * ledger job is still being worked (waiting, running, or delayed for a retry). A leaf: the composer
 * injects it by token, so it never imports the processor (and the module graph behind it).
 */
export interface FactLedgerJobProbe {
  isLive(job: { consultationId: string; encounterSeq: number; inputDigest: string }): Promise<boolean>;
}

export const FactLedgerJobProbeToken = Symbol('FactLedgerJobProbe');
