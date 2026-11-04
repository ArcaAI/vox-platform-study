/** Per-N aggregation, and the Markdown table. Pure. Reports carry counts and timings, never transcript text. */
import type { SessionRecord, SessionState } from './session';
import { mergeTally, percentile, summarize, tally, type LatencySummary } from './stats';

export interface SessionReport extends SessionRecord {
  eouToFinalMs: LatencySummary;
  partialLatencyMs: LatencySummary;
  pacingLagMs: LatencySummary;
}

export interface StepReport {
  n: number;
  sessionsStarted: number;
  sessionsNotStarted: number;
  sessionsCompleted: number;
  sessionsLost: number;
  sessionsAborted: number;
  sessionsWithEveryFrameAccepted: number;
  notStartedReasons: Record<string, number>;
  lostReasons: Record<string, number>;
  closeCodes: Record<string, number>;
  closeReasons: Record<string, number>;
  errorFrames: Record<string, number>;
  gaps: Record<string, number>;
  droppedPartials: number;
  framesPlanned: number;
  framesSent: number;
  finalCount: number;
  maxBufferedBytes: number;
  createMs: LatencySummary;
  connectMs: LatencySummary;
  readyMs: LatencySummary;
  eouToFinalMs: LatencySummary;
  partialLatencyMs: LatencySummary;
  endOfAudioToLastFinalMs: LatencySummary;
  pacingLagMs: LatencySummary;
  /** Pacing p95 exceeded one frame: the step measured this driver as much as the platform. */
  driverFellBehind: boolean;
  /** Sessions this driver could not confirm it ended. Non-empty means look at the cluster. */
  teardownFailures: string[];
  sessions: SessionReport[];
}

const numbers = (values: readonly (number | null)[]): number[] => values.filter((value): value is number => value !== null);

export function summarizeStep(n: number, frameMs: number, states: readonly SessionState[]): StepReport {
  const records = states.map((state) => state.record);
  const started = records.filter((record) => record.connectMs !== null);
  const withOutcome = (outcome: SessionRecord['outcome']) => records.filter((record) => record.outcome === outcome);

  const errorFrames: Record<string, number> = {};
  const gaps: Record<string, number> = {};
  for (const record of records) {
    mergeTally(errorFrames, record.errorFrames);
    mergeTally(gaps, record.gaps);
  }

  const closed = records.filter((record) => record.closeCode !== null);
  const pacing = states.flatMap((state) => state.samples.pacingLagMs);

  return {
    n,
    sessionsStarted: started.length,
    sessionsNotStarted: withOutcome('not-started').length,
    sessionsCompleted: withOutcome('completed').length,
    sessionsLost: withOutcome('lost').length,
    sessionsAborted: withOutcome('aborted').length,
    sessionsWithEveryFrameAccepted: records.filter((record) => record.allFramesAccepted).length,
    notStartedReasons: tally(withOutcome('not-started').map((record) => record.reason ?? 'unknown')),
    lostReasons: tally(withOutcome('lost').map((record) => record.reason ?? 'unknown')),
    closeCodes: tally(started.map((record) => (record.closeCode === null ? 'none' : String(record.closeCode)))),
    closeReasons: tally(closed.map((record) => [record.closeCode, record.closeReason].filter(Boolean).join(' '))),
    errorFrames,
    gaps,
    droppedPartials: records.reduce((sum, record) => sum + record.droppedPartials, 0),
    framesPlanned: records.reduce((sum, record) => sum + record.framesPlanned, 0),
    framesSent: records.reduce((sum, record) => sum + record.framesSent, 0),
    finalCount: records.reduce((sum, record) => sum + record.finalCount, 0),
    maxBufferedBytes: records.reduce((max, record) => Math.max(max, record.maxBufferedBytes), 0),
    createMs: summarize(numbers(records.map((record) => record.createMs))),
    connectMs: summarize(numbers(records.map((record) => record.connectMs))),
    readyMs: summarize(numbers(records.map((record) => record.readyMs))),
    eouToFinalMs: summarize(states.flatMap((state) => state.samples.eouToFinalMs)),
    partialLatencyMs: summarize(states.flatMap((state) => state.samples.partialLatencyMs)),
    endOfAudioToLastFinalMs: summarize(numbers(records.map((record) => record.endOfAudioToLastFinalMs))),
    pacingLagMs: summarize(pacing),
    driverFellBehind: (percentile(pacing, 95) ?? 0) > frameMs,
    teardownFailures: records
      .filter((record) => record.teardown === 'remove-failed' || record.teardown === 'incomplete')
      .map((record) => record.sessionId ?? `unknown id (session #${record.index}, create still in flight)`),
    sessions: states.map((state) => ({
      ...state.record,
      eouToFinalMs: summarize(state.samples.eouToFinalMs),
      partialLatencyMs: summarize(state.samples.partialLatencyMs),
      pacingLagMs: summarize(state.samples.pacingLagMs),
    })),
  };
}

const counts = (tallied: Record<string, number>): string =>
  Object.entries(tallied)
    .map(([key, count]) => `${key}×${count}`)
    .join(', ') || '-';

const whole = (value: number | null): string => (value === null ? '-' : String(Math.round(value)));
const p50p95 = (summary: LatencySummary): string => `${whole(summary.p50)} / ${whole(summary.p95)}`;

const HEADER = [
  'N',
  'Started',
  'Not started',
  'Lost',
  'Aborted',
  'Close codes',
  'Connect p50 / p95 ms',
  'EOU→final p50 / p95 ms',
  'End of audio→last final p50 / p95 ms',
  'Error frames',
  'Gaps',
  'Driver lag p95 ms',
];

export function renderMarkdown(steps: readonly StepReport[]): string {
  const row = (cells: readonly (string | number)[]) => `| ${cells.join(' | ').replaceAll('\n', ' ')} |`;
  const lines = [row(HEADER), row(HEADER.map(() => '---'))];
  for (const step of steps) {
    lines.push(
      row([
        step.n,
        step.sessionsStarted,
        step.sessionsNotStarted,
        step.sessionsLost,
        step.sessionsAborted,
        counts(step.closeCodes),
        p50p95(step.connectMs),
        p50p95(step.eouToFinalMs),
        p50p95(step.endOfAudioToLastFinalMs),
        counts(step.errorFrames),
        counts(step.gaps),
        `${whole(step.pacingLagMs.p95)}${step.driverFellBehind ? ' (driver fell behind: step not valid)' : ''}`,
      ]),
    );
  }
  const notes: string[] = [];
  for (const step of steps) {
    if (step.sessionsLost > 0) notes.push(`- N=${step.n} lost: ${counts(step.lostReasons)}`);
    if (step.sessionsNotStarted > 0) notes.push(`- N=${step.n} not started: ${counts(step.notStartedReasons)}`);
    if (step.teardownFailures.length > 0) notes.push(`- **N=${step.n} could not confirm these sessions ended: ${step.teardownFailures.join(', ')}**`);
  }
  return [...lines, ...(notes.length > 0 ? ['', ...notes] : [])].join('\n');
}
