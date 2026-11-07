/**
 * TASK-1127 AC-3 — the 409 `CONSULTATION_NOT_STOPPED` keeps its code, and its guidance matches the state:
 * an OPEN consultation never started capture, so "stop the recording" is a dead end for it.
 */
import { ConflictException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { TenantSettingsService } from '../../../settings-registry/tenant-settings.service';
import { SummaryTriggerService } from '../summary-trigger.service';
import { CONSULTATION_NOT_STOPPED } from '../summary-trigger';

const manual = { summaryTrigger: { mode: 'manual', source: 'system', resolvedAt: 'x' } };

function service() {
  const tenantSettings = new TenantSettingsService({ getValueFromCache: vi.fn(), getTenantValueFromCache: vi.fn() } as never);
  return new SummaryTriggerService({ findByIdOrNull: vi.fn() } as never, tenantSettings, { findByIdOrNull: vi.fn() } as never);
}

async function refusalFor(status: string): Promise<{ code: string; message: string; status: string }> {
  const refusal = await service()
    .assertRequestable({ tenantId: 't', departmentId: null, status, metadata: manual })
    .catch((e: unknown) => e);
  expect(refusal).toBeInstanceOf(ConflictException);
  return (refusal as ConflictException).getResponse() as { code: string; message: string; status: string };
}

describe('assertRequestable — guidance by state (TASK-1127 AC-3)', () => {
  it('OPEN: same code, and the message says capture was never started and gives the real sequence', async () => {
    const body = await refusalFor('OPEN');
    expect(body.code).toBe(CONSULTATION_NOT_STOPPED);
    expect(body.status).toBe('OPEN');
    expect(body.message).toMatch(/never started/i);
    expect(body.message).toMatch(/start/);
    expect(body.message).toMatch(/stop/);
    expect(body.message).toContain('context');
  });

  it.each(['RECORDING', 'PAUSED'])('%s: keeps "stop first" and does not talk about starting', async (status) => {
    const body = await refusalFor(status);
    expect(body.code).toBe(CONSULTATION_NOT_STOPPED);
    expect(body.status).toBe(status);
    expect(body.message).toMatch(/Stop the recording/);
    expect(body.message).not.toMatch(/never started/i);
  });
});

describe('assertRequestable — a manual note needs input for the current encounter (TASK-1127 AC-8)', () => {
  const auto = { summaryTrigger: { mode: 'auto_on_stop', source: 'tenant', resolvedAt: 'x' } };

  function withCount(count: number) {
    const contextItems = { count: vi.fn(async () => count) };
    const tenantSettings = new TenantSettingsService({ getValueFromCache: vi.fn(), getTenantValueFromCache: vi.fn() } as never);
    const svc = new SummaryTriggerService(
      { findByIdOrNull: vi.fn() } as never,
      tenantSettings,
      { findByIdOrNull: vi.fn() } as never,
      undefined,
      contextItems as never,
    );
    return { svc, contextItems };
  }
  const subject = (extra: Record<string, unknown> = {}) => ({
    id: 'c-1',
    tenantId: 't',
    departmentId: null,
    status: 'STOPPED',
    currentEncounterSeq: 2,
    metadata: manual,
    ...extra,
  });

  it('STOPPED + manual + nothing for the current encounter → 409 CONSULTATION_NO_ENCOUNTER_INPUT', async () => {
    const { svc } = withCount(0);
    const refusal = await svc.assertRequestable(subject()).catch((e: unknown) => e);
    expect(refusal).toBeInstanceOf(ConflictException);
    expect((refusal as ConflictException).getResponse()).toMatchObject({ code: 'CONSULTATION_NO_ENCOUNTER_INPUT', status: 'STOPPED' });
    expect(((refusal as ConflictException).getResponse() as { message: string }).message).toContain('context');
  });

  it('counts only this consultation and this encounter, in one count query (no row reads)', async () => {
    const { svc, contextItems } = withCount(1);
    await expect(svc.assertRequestable(subject())).resolves.toBeUndefined();
    expect(contextItems.count).toHaveBeenCalledTimes(1);
    const where = (contextItems.count.mock.calls[0] as unknown as [{ where: Record<string, unknown> }])[0].where;
    expect(where).toMatchObject({ consultationId: 'c-1' });
    const text = JSON.stringify(where);
    // segments, the transcript item, work notes, case notes and attachments are input; the open context's STRUCTURED items are not
    for (const type of ['TRANSCRIPT_SEGMENT', 'TRANSCRIPT', 'WORKNOTE', 'CASE_NOTE', 'ATTACHMENT']) expect(text).toContain(`"${type}"`);
    expect(text).not.toContain('"STRUCTURED"');
    expect(text).toContain('"encounterSeq":2');
  });

  it('auto_on_stop is not gated here (the stop pipeline owns that path)', async () => {
    const { svc, contextItems } = withCount(0);
    await expect(svc.assertRequestable(subject({ metadata: auto }))).resolves.toBeUndefined();
    expect(contextItems.count).not.toHaveBeenCalled();
  });

  // BUG-009 OD-B: a locked consultation is refused before the input count is read.
  it.each(['APPROVED', 'CLOSED_COMPLETE', 'CLOSED_INCOMPLETE'])('%s is refused without reading the input count', async (status) => {
    const { svc, contextItems } = withCount(0);
    await expect(svc.assertRequestable(subject({ status }))).rejects.toBeInstanceOf(ConflictException);
    expect(contextItems.count).not.toHaveBeenCalled();
  });

  it('STOPPED + FINALIZING_TRANSCRIPT with nothing persisted yet is NOT refused: the stop final has not landed', async () => {
    const { svc, contextItems } = withCount(0);
    await expect(svc.assertRequestable(subject({ processing: 'FINALIZING_TRANSCRIPT' }))).resolves.toBeUndefined();
    expect(contextItems.count).not.toHaveBeenCalled();
  });

  it.each([null, undefined, 'TRANSCRIPT_READY', 'SUMMARIZING'])('STOPPED with processing %s and no input is still refused', async (processing) => {
    const { svc } = withCount(0);
    const refusal = await svc.assertRequestable(subject({ processing })).catch((e: unknown) => e);
    expect(refusal).toBeInstanceOf(ConflictException);
    expect((refusal as ConflictException).getResponse()).toMatchObject({ code: 'CONSULTATION_NO_ENCOUNTER_INPUT' });
  });

  it('a subject without an id, or an unwired repository, is not gated (never blocks on what it cannot see)', async () => {
    const { svc } = withCount(0);
    await expect(svc.assertRequestable(subject({ id: undefined }))).resolves.toBeUndefined();
    await expect(service().assertRequestable(subject())).resolves.toBeUndefined();
  });
});
