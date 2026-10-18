/**
 * TASK-1078 N4 item 3 — a regenerate / resume SUPERSEDES the governing run; the superseded run's
 * still-OPEN warnings are history, not something the clinician must acknowledge again. The list keeps
 * them (history) but reports them closed with resolution `superseded`, and `unacknowledgedNoticeIds`
 * counts only the current run's (and run-less) notices — so an unchanged regenerate no longer turns
 * "Safety check ×2" into "×4".
 */
import { describe, expect, it, vi } from 'vitest';
import { GuardrailNoticeStatus, GuardrailNoticeType } from '@arcaai/domains';
import { GuardrailNoticeService } from '../guardrail-notice.service';

const TENANT = 'tenant-1';
const CONSULTATION = 'c-1';
const OLD_RUN = 'run-old';
const NEW_RUN = 'run-new';
const DECIDED_AT = '2026-10-18T14:53:00.127Z';

type Row = Record<string, unknown>;

function notice(id: string, overrides: Row = {}): Row {
  return {
    id,
    tenantId: TENANT,
    consultationId: CONSULTATION,
    runId: NEW_RUN,
    nodeId: 'n_finalize',
    type: GuardrailNoticeType.WARNING,
    direction: 'INBOUND',
    action: 'warn',
    checks: [{ checkId: 'prompt_safety', category: 'unsafe', severity: 'medium' }],
    itemIds: [],
    messageKey: 'guardrail.warning.generic',
    severity: 'medium',
    requiresAcknowledgement: true,
    resumable: false,
    policyVersion: 'pv-1',
    status: GuardrailNoticeStatus.OPEN,
    resolution: null,
    resolvedBy: null,
    resolvedAt: null,
    createdAt: new Date('2026-10-18T14:53:01.620Z'),
    ...overrides,
  };
}

function harness(open: Row[], marker: Row | null) {
  const consultation = {
    id: CONSULTATION,
    tenantId: TENANT,
    metadata: marker ? { governingEngine: { engine: 'tenant-workflow', workflowDefinitionSlug: 'wf', ...marker } } : {},
  };
  const consultations = { findByIdOrNull: vi.fn(async (id: string) => (id === CONSULTATION ? consultation : null)) };
  const notices = { findOpenByConsultation: vi.fn(async () => open), findAll: vi.fn(async () => []) };
  const cls = { get: vi.fn((key: string) => (key === 'tenantId' ? TENANT : undefined)), set: vi.fn() };
  const service = new GuardrailNoticeService(
    consultations as never,
    notices as never,
    {} as never,
    {} as never,
    { emit: vi.fn() } as never,
    cls as never,
  );
  return service;
}

describe('GuardrailNoticeService.list — notices of a superseded governing run (TASK-1078)', () => {
  const marker = { workflowRunId: NEW_RUN, supersededRunId: OLD_RUN, decidedAt: DECIDED_AT };

  it('counts only the current run: the superseded run`s open warning is history, reported superseded', async () => {
    const old = notice('n-old', { runId: OLD_RUN, createdAt: new Date('2026-10-18T14:50:56.405Z') });
    const current = notice('n-new');
    const page = await harness([old, current], marker).list(CONSULTATION);

    expect(page.unacknowledgedNoticeIds).toEqual(['n-new']);
    expect(page.notices.map((n) => n.noticeId)).toEqual(['n-old', 'n-new']);
    expect(page.notices[0]).toMatchObject({ status: 'resolved', resolution: 'superseded', runId: OLD_RUN });
    expect(page.notices[1]).toMatchObject({ status: 'open', resolution: null });
  });

  it('an older run of the chain (raised before the current run took over) is superseded too', async () => {
    const older = notice('n-older', { runId: 'run-oldest', createdAt: new Date('2026-10-18T14:46:36.053Z') });
    const page = await harness([older, notice('n-new')], marker).list(CONSULTATION);
    expect(page.unacknowledgedNoticeIds).toEqual(['n-new']);
    expect(page.notices[0]).toMatchObject({ status: 'resolved', resolution: 'superseded' });
  });

  it('a late notice of the superseded run (written after the hand-over) is still superseded', async () => {
    const late = notice('n-late', { runId: OLD_RUN, createdAt: new Date('2026-10-18T14:53:05.000Z') });
    const page = await harness([late], marker).list(CONSULTATION);
    expect(page.unacknowledgedNoticeIds).toEqual([]);
  });

  it('keeps run-less (live path) notices, another run raised after the hand-over, and every block open', async () => {
    const live = notice('n-live', { runId: null, createdAt: new Date('2026-10-18T14:40:00.000Z') });
    const later = notice('n-section', { runId: 'run-section-regen', createdAt: new Date('2026-10-18T14:54:00.000Z') });
    const block = notice('n-block', {
      runId: OLD_RUN,
      type: GuardrailNoticeType.BLOCKED,
      action: 'block',
      messageKey: 'guardrail.blocked.inbound',
      createdAt: new Date('2026-10-18T14:50:00.000Z'),
    });
    const page = await harness([live, block, later], marker).list(CONSULTATION);
    expect(page.unacknowledgedNoticeIds).toEqual(['n-live', 'n-block', 'n-section']);
    expect(page.notices.every((n) => n.status === 'open')).toBe(true);
  });

  it('without a governing marker nothing is superseded', async () => {
    const page = await harness([notice('n-a', { runId: OLD_RUN }), notice('n-b')], null).list(CONSULTATION);
    expect(page.unacknowledgedNoticeIds).toEqual(['n-a', 'n-b']);
  });
});
