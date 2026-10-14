/**
 * TASK-1068 — `waitingOn` beside the governing run's status: what a RUNNING run is parked on,
 * without a new status value. The watcher writes `GUARDRAIL_HOLD` on the marker from the run's own
 * `run.paused`; `HUMAN_REVIEW` (and a consultation-level hold) is derived at read time from the
 * consultation's processing, because the review gate emits no run event of its own.
 */
import { describe, expect, it } from 'vitest';
import { governingRunOf, readGoverningEngineMarker, withGoverningEngineMarker } from '../governing-engine';

const RUN = '01a08a8d-65fb-742b-824e-1c94af99e898';
const base = { engine: 'tenant-workflow', workflowRunId: RUN, workflowDefinitionSlug: 'wf', decidedAt: '2026-10-14T09:00:00.000Z' };
const meta = (extra: Record<string, unknown> = {}) => ({ governingEngine: { ...base, ...extra } });

describe('governing marker: waitingOn', () => {
  it('reads and writes waitingOn + waitingSince while the run is RUNNING', () => {
    const written = withGoverningEngineMarker(
      {},
      { workflowRunId: RUN, workflowDefinitionSlug: 'wf', waitingOn: 'GUARDRAIL_HOLD', waitingSince: '2026-10-14T10:00:00.000Z' },
    );
    expect(readGoverningEngineMarker(written)).toMatchObject({ waitingOn: 'GUARDRAIL_HOLD', waitingSince: '2026-10-14T10:00:00.000Z' });
  });

  it('a terminal stamp clears it', () => {
    const marker = readGoverningEngineMarker(meta({ waitingOn: 'GUARDRAIL_HOLD', waitingSince: '2026-10-14T10:00:00.000Z' }))!;
    const written = withGoverningEngineMarker(meta(), { ...marker, runStatus: 'COMPLETED' });
    const read = readGoverningEngineMarker(written)!;
    expect(read.waitingOn).toBeUndefined();
    expect(read.waitingSince).toBeUndefined();
  });

  it('an unknown value reads as absent', () => {
    expect(readGoverningEngineMarker(meta({ waitingOn: 'SOMETHING_ELSE' }))!.waitingOn).toBeUndefined();
  });
});

describe('governingRunOf: waitingOn', () => {
  it('the marker says GUARDRAIL_HOLD', () => {
    expect(governingRunOf(meta({ waitingOn: 'GUARDRAIL_HOLD', waitingSince: '2026-10-14T10:00:00.000Z' }))).toMatchObject({
      status: 'RUNNING',
      waitingOn: 'GUARDRAIL_HOLD',
      waitingSince: '2026-10-14T10:00:00.000Z',
    });
  });

  it('derives HUMAN_REVIEW from a RUNNING run on a consultation awaiting review', () => {
    const at = new Date('2026-10-14T11:00:00.000Z');
    expect(governingRunOf(meta(), { processing: 'AWAITING_REVIEW', processingReason: null, processingUpdatedAt: at })).toMatchObject({
      waitingOn: 'HUMAN_REVIEW',
      waitingSince: at.toISOString(),
    });
  });

  it('a consultation-level guardrail hold reads GUARDRAIL_HOLD, not HUMAN_REVIEW', () => {
    expect(governingRunOf(meta(), { processing: 'AWAITING_REVIEW', processingReason: 'GUARDRAIL_HOLD' })).toMatchObject({
      waitingOn: 'GUARDRAIL_HOLD',
    });
    expect(governingRunOf(meta(), { processing: 'AWAITING_REVIEW', processingReason: 'EGRESS_REDACTION_UNAVAILABLE' })).toMatchObject({
      waitingOn: 'GUARDRAIL_HOLD',
    });
  });

  it('the marker wins over the processing inference', () => {
    expect(governingRunOf(meta({ waitingOn: 'GUARDRAIL_HOLD' }), { processing: 'AWAITING_REVIEW', processingReason: null })).toMatchObject({
      waitingOn: 'GUARDRAIL_HOLD',
    });
  });

  it('a finished run waits on nothing, whatever the consultation is doing', () => {
    const summary = governingRunOf(meta({ runStatus: 'COMPLETED' }), { processing: 'AWAITING_REVIEW', processingReason: null });
    expect(summary).not.toHaveProperty('waitingOn');
  });

  it('a running run waiting on nothing carries no waitingOn key (unchanged shape)', () => {
    expect(governingRunOf(meta(), { processing: 'IDLE', processingReason: null })).toEqual({
      workflowDefinitionSlug: 'wf',
      workflowRunId: RUN,
      status: 'RUNNING',
      degraded: false,
      decidedAt: base.decidedAt,
      failureReason: null,
    });
  });
});
