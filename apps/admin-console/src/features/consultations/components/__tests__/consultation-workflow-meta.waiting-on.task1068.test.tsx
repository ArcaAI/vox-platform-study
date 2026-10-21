/**
 * TASK-1068 — the workflow chip reads `governingRun.waitingOn` first: a RUNNING run parked at a
 * guardrail hold or a clinician review says so, from the run itself. A gateway that predates the
 * field still gets the old inference from the consultation's processing.
 */
import { cleanup, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import type { GoverningRun } from '../../api/types';
import { ConsultationWorkflowMeta } from '../consultation-workflow-meta';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
beforeEach(() =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ items: [] })),
  ),
);

function run(overrides: Partial<GoverningRun> = {}): GoverningRun {
  return {
    workflowDefinitionSlug: 'cardiology-intake',
    workflowRunId: 'wr-1',
    status: 'RUNNING',
    degraded: false,
    decidedAt: '2026-09-17T10:00:00.000Z',
    failureReason: null,
    ...overrides,
  };
}

describe('ConsultationWorkflowMeta — waitingOn', () => {
  it('GUARDRAIL_HOLD: says the run is held by a safety check, even beside an "awaiting review" consultation', () => {
    renderWithProviders(
      <ConsultationWorkflowMeta run={run({ waitingOn: 'GUARDRAIL_HOLD', waitingSince: '2026-10-14T10:00:00.000Z' })} awaitingReview />,
    );
    expect(screen.getByText('Held by safety check')).toBeTruthy();
    expect(screen.queryByText('Awaiting review gate')).toBeNull();
  });

  it('HUMAN_REVIEW: awaiting review, with no processing hint needed', () => {
    renderWithProviders(<ConsultationWorkflowMeta run={run({ waitingOn: 'HUMAN_REVIEW' })} />);
    expect(screen.getByText('Awaiting review gate')).toBeTruthy();
  });

  it('no waitingOn from an older gateway: falls back to the processing inference', () => {
    renderWithProviders(<ConsultationWorkflowMeta run={run()} awaitingReview />);
    expect(screen.getByText('Awaiting review gate')).toBeTruthy();
  });

  it('waitingOn null on a running run with no review: plain Running', () => {
    renderWithProviders(<ConsultationWorkflowMeta run={run({ waitingOn: null })} />);
    expect(screen.getByText('Running')).toBeTruthy();
  });

  // TASK-1080 D12 — a NOTE_READY consultation whose run is parked on the doctor-review node would
  // otherwise read as a bare "Running" beside a finished note.
  it('NOTE_READY consultation with a RUNNING run: "Waiting on review", not bare Running', () => {
    renderWithProviders(<ConsultationWorkflowMeta run={run({ waitingOn: null })} noteReady />);
    expect(screen.getByText('Waiting on review')).toBeTruthy();
    expect(screen.queryByText('Running')).toBeNull();
  });

  it('NOTE_READY does not mask a safety-check hold', () => {
    renderWithProviders(<ConsultationWorkflowMeta run={run({ waitingOn: 'GUARDRAIL_HOLD' })} noteReady />);
    expect(screen.getByText('Held by safety check')).toBeTruthy();
  });

  it('a finished run is unaffected by noteReady', () => {
    renderWithProviders(<ConsultationWorkflowMeta run={run({ status: 'COMPLETED' })} noteReady />);
    expect(screen.getByText('Completed')).toBeTruthy();
  });
});
