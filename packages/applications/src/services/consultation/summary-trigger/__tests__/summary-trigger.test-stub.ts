/**
 * TASK-1101 — the shared `ISummaryTriggerService` stub for the consumer suites (stop, re-finalise,
 * handoff, settle). `summaryTriggerStub('auto_on_stop')` keeps a pre-1101 suite on today's
 * behaviour; `summaryTriggerStub('manual')` drives the manual-mode twins.
 *
 * Releases are kept in memory, keyed by consultation, so a suite can assert on them and a later
 * `isReleased` sees an earlier `release` exactly as the Redis-backed service would.
 */
import { vi } from 'vitest';
import type { ConsultationSummaryTriggerMode } from '../../../settings-registry/descriptors/consultation-summary-trigger.descriptors';
import { CONSULTATION_NOT_STOPPED, releaseMatches, type ISummaryTriggerService, type SummaryRelease } from '../summary-trigger';
import { ConflictException } from '@nestjs/common';

export function summaryTriggerStub(mode: ConsultationSummaryTriggerMode, source: 'department' | 'tenant' | 'system' | 'code-default' = 'tenant') {
  const releases = new Map<string, SummaryRelease>();
  const resolved = { mode, source };
  const stub = {
    releases,
    resolve: vi.fn(async () => ({ ...resolved })),
    effectiveFor: vi.fn(async () => ({ ...resolved })),
    isManual: vi.fn(async () => mode === 'manual'),
    assertRequestable: vi.fn(async (consultation: { status?: unknown }) => {
      if (mode === 'manual' && ['OPEN', 'RECORDING', 'PAUSED'].includes(String(consultation.status))) {
        throw new ConflictException({ code: CONSULTATION_NOT_STOPPED, message: 'Stop the recording before requesting the note.' });
      }
    }),
    release: vi.fn(async (consultationId: string, input: { stateKey: string; runId?: string }) => {
      releases.set(consultationId, {
        trigger: 'MANUAL_REQUEST',
        stateKey: input.stateKey,
        ...(input.runId ? { runId: input.runId } : {}),
        releasedAt: new Date().toISOString(),
      });
    }),
    isReleased: vi.fn(async (consultation: { id: string }, input: { stateKey: string; runId?: string }) =>
      releaseMatches(releases.get(consultation.id) ?? null, input),
    ),
    recordManualRequest: vi.fn(async () => undefined),
  };
  return stub as typeof stub & ISummaryTriggerService;
}
