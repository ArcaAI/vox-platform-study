/**
 * TASK-1079 round 14, item 3 — a governed SECTION regenerate supersedes the governing run; the
 * fresh run's finalizer reads the live handoff. The handoff composed a `final` plan for every run,
 * so the "Plan" regenerate rewrote six sections. The supersede now records the section target on
 * the marker for the run it started (`regenerateSectionKeys`): the handoff composes a
 * `section_regen` plan for THAT run only — any other run (the open-time run, a later whole-note
 * regenerate) still gets a `final` plan.
 */
import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { LiveDocumentationService } from '../live-documentation.service';

const TENANT = 'tenant-section-regen';
const CID = 'consultation-section-regen';
const RECORD = {
  endedAt: '2026-10-19T09:47:00.000Z',
  tenantId: TENANT,
  outputs: {},
  noteNodeIds: ['n_summary'],
  documentTemplateSlug: 'arcaai-bren',
};
const ref = { consultationId: CID, mode: 'section_regen' as const, planId: '0199a000-0000-7000-8000-000000000009' };

function buildService(composeNotePlan: ReturnType<typeof vi.fn>, marker: Record<string, unknown>) {
  const stored = new Map<string, string>([[`live-doc:handoff:${CID}`, JSON.stringify(RECORD)]]);
  const cache = {
    get: vi.fn(async (key: string) => stored.get(key) ?? null),
    exists: vi.fn(async (key: string) => stored.has(key)),
    set: vi.fn().mockResolvedValue(undefined),
    setex: vi.fn(async (key: string, _ttl: number, value: string) => {
      stored.set(key, value);
    }),
    publish: vi.fn().mockResolvedValue(undefined),
    del: vi.fn().mockResolvedValue(undefined),
  };
  const args: unknown[] = new Array(34).fill(undefined);
  args[0] = { axiosRef: { post: vi.fn() }, post: vi.fn() };
  args[1] = { get: vi.fn(() => undefined) };
  args[2] = cache;
  args[3] = { subscribeToChannel: vi.fn(), unsubscribeFromChannel: vi.fn() };
  args[15] = {
    findById: vi.fn(async () => ({
      id: CID,
      tenantId: TENANT,
      doctorId: 'doctor-1',
      departmentId: null,
      status: 'STOPPED',
      metadata: { governingEngine: { engine: 'tenant-workflow', workflowDefinitionSlug: 'arcaai-bren-consultation', ...marker } },
      segmentSeqHead: 90,
      currentEncounterSeq: 2,
    })),
  };
  args[32] = { composeNotePlan };
  return new (LiveDocumentationService as unknown as new (...a: unknown[]) => LiveDocumentationService)(...args);
}

describe('readLiveHandoff — a governed section regenerate composes a section_regen plan', () => {
  it('the run the marker names with regenerateSectionKeys gets a section_regen plan for exactly those sections', async () => {
    const composeNotePlan = vi.fn().mockResolvedValue({ notePlanRef: ref, strategy: 'single_pass', callCount: 1 });
    const service = buildService(composeNotePlan, { workflowRunId: 'run-regen', regenerateSectionKeys: ['plan_of_care_current'] });

    const handoff = await service.readLiveHandoff(CID, ['n_summary'], 'run-regen');

    expect(handoff.outputs).toEqual({ n_summary: { text: '', note_plan_ref: ref } });
    expect(composeNotePlan).toHaveBeenCalledWith(
      CID,
      { tenantId: TENANT, mode: 'section_regen', sectionKeys: ['plan_of_care_current'] },
      { documentTemplateSlug: 'arcaai-bren' },
    );
  });

  it('a run the marker does not name (or names without sections) gets a final plan', async () => {
    for (const marker of [{ workflowRunId: 'run-regen', regenerateSectionKeys: ['plan_of_care_current'] }, { workflowRunId: 'run-other' }]) {
      const composeNotePlan = vi.fn().mockResolvedValue({ notePlanRef: { ...ref, mode: 'final' }, strategy: 'single_pass', callCount: 1 });
      const service = buildService(composeNotePlan, marker);
      await service.readLiveHandoff(CID, ['n_summary'], 'run-other');
      expect(composeNotePlan.mock.calls[0]![1]).toEqual({ tenantId: TENANT, mode: 'final' });
    }
  });

  it('a section target the note cannot serve fails the note path closed instead of leaving the run polling', async () => {
    const composeNotePlan = vi
      .fn()
      .mockRejectedValue(new BadRequestException({ code: 'NOTE_SECTION_UNKNOWN', message: "The note has no section 'nope'." }));
    const service = buildService(composeNotePlan, { workflowRunId: 'run-regen', regenerateSectionKeys: ['nope'] });

    const handoff = await service.readLiveHandoff(CID, ['n_summary'], 'run-regen');

    expect(handoff.outputs).toEqual({ n_summary: { text: '', note_plan_error: 'NOTE_SECTION_UNKNOWN' } });
  });
});
