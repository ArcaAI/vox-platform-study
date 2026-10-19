/**
 * TASK-1079 round 14, item 3 — a SECTION regenerate on a governed consultation rewrote the whole
 * note. The ALaaS uplink `generate { target: { kind: 'SECTION', sectionKey: 'plan_of_care_current' } }`
 * reached `summary/async` with `sectionKeys` and `EncounterRefinalizeService.onExplicitRequest`, but
 * the governed lane superseded the governing run with no section target: the fresh run's live
 * handoff composed a `final` plan and the finalizer rewrote six sections (and dropped the ED safety
 * net). Evidence: api.log 16:47:32 "Governed resume — … re-finalises the whole visit" followed by
 * "Note plan composed for the live handoff … strategy=single_pass".
 *
 * Contract: the section target travels with the supersede and is recorded on the governing-engine
 * marker for the run it started (`regenerateSectionKeys`), so the live handoff composes a
 * `section_regen` plan for that run — the untargeted sections are preserved from the latest version.
 */
import { OptimisticConcurrencyException } from '@arcaai/exceptions';
import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { readGoverningEngineMarker, withGoverningEngineMarker } from '../../governing-engine';
import { ConsultationWorkflowDispatchService } from '../consultation-workflow-dispatch.service';
import { EncounterRefinalizeService } from '../encounter-refinalize.service';

const TENANT = '50000000-0000-0000-0000-000000000001';
const CID = '01a15384-a02b-77cf-a0b0-29ef86ced950';
const FT = '01a15388-b3de-7ed1-a6b6-6fa88c80968c';
const GOVERNED = { engine: 'tenant-workflow', workflowRunId: 'run-open', workflowDefinitionSlug: 'arcaai-bren-consultation' };

describe('governed section regenerate — the target reaches the superseding run', () => {
  function refinalizer() {
    const consultation = {
      id: CID,
      tenantId: TENANT,
      status: 'STOPPED',
      processing: 'AWAITING_REVIEW',
      processingReason: 'NOTE_COVERAGE_GAPS:4',
      currentEncounterSeq: 2,
      segmentSeqHead: 90,
      doctorId: 'doctor-1',
      metadata: { governingEngine: { ...GOVERNED, supersedeTriggerId: `refinalize:${FT}:v2`, supersededRunId: 'run-0' } },
    };
    const item = {
      id: FT,
      consultationId: CID,
      tenantId: TENANT,
      type: 'FULL_TRANSCRIPT',
      currentVersionNumber: 2,
      content: '…',
      metaData: { segmentCount: 90 },
    };
    const store = new Map<string, string>();
    const redis = {
      eval: vi.fn(async (script: string, _n: number, key: string, value: string) => {
        if (script.includes("'NX'") && store.has(key)) return null;
        store.set(key, value);
        return 'OK';
      }),
      get: vi.fn(async (key: string) => store.get(key) ?? null),
      del: vi.fn(async (key: string) => void store.delete(key)),
    };
    const dispatch = { supersedeGoverningRun: vi.fn().mockResolvedValue({ superseded: true, runId: 'run-regen', supersededRunId: 'run-open' }) };
    const service = new EncounterRefinalizeService(
      { findByIdOrNull: vi.fn(async () => ({ ...consultation })) } as never,
      { findByIdOrNull: vi.fn(async () => item), findFullTranscript: vi.fn(async () => item), findByType: vi.fn(async () => []) } as never,
      { start: vi.fn() } as never,
      { run: vi.fn(async (fn: () => unknown) => fn()), set: vi.fn(), get: vi.fn() } as never,
      { composeNotePlan: vi.fn() } as never,
      dispatch as never,
      redis as never,
      { setProcessing: vi.fn() } as never,
    );
    return { service, dispatch };
  }

  it('a section regenerate hands its sectionKeys to supersedeGoverningRun', async () => {
    const { service, dispatch } = refinalizer();
    const outcome = await service.onExplicitRequest({
      consultationId: CID,
      tenantId: TENANT,
      userId: 'doctor-1',
      jobId: 'harness-doc-7c7e9f3e',
      sectionKeys: ['plan_of_care_current'],
    });
    expect(outcome).toMatchObject({ kind: 'started', lane: 'governed' });
    expect(dispatch.supersedeGoverningRun.mock.calls[0]![0]).toMatchObject({ sectionKeys: ['plan_of_care_current'] });
  });

  it('a whole-note regenerate sends no section target', async () => {
    const { service, dispatch } = refinalizer();
    await service.onExplicitRequest({ consultationId: CID, tenantId: TENANT, userId: 'doctor-1', jobId: 'harness-doc-417463f2' });
    expect(dispatch.supersedeGoverningRun.mock.calls[0]![0]).not.toHaveProperty('sectionKeys');
  });
});

describe('harness-doc lane — a section target the note cannot serve is refused, never widened to the whole note', () => {
  it('NOTE_SECTION_UNKNOWN from the composer fails the request; no run starts without a plan', async () => {
    const consultation = {
      id: CID,
      tenantId: TENANT,
      status: 'STOPPED',
      processing: 'AWAITING_REVIEW',
      processingReason: 'NOTE_READY',
      currentEncounterSeq: 1,
      segmentSeqHead: 11,
      doctorId: 'doctor-1',
      metadata: null,
    };
    const item = {
      id: FT,
      consultationId: CID,
      tenantId: TENANT,
      type: 'FULL_TRANSCRIPT',
      currentVersionNumber: 1,
      content: '…',
      metaData: { segmentCount: 11 },
    };
    const harnessGateway = { start: vi.fn() };
    const composer = {
      composeNotePlan: vi
        .fn()
        .mockRejectedValue(new BadRequestException({ code: 'NOTE_SECTION_UNKNOWN', message: "The note has no section 'nope'." })),
    };
    const service = new EncounterRefinalizeService(
      { findByIdOrNull: vi.fn(async () => ({ ...consultation })) } as never,
      { findByIdOrNull: vi.fn(async () => item), findFullTranscript: vi.fn(async () => item), findByType: vi.fn(async () => []) } as never,
      harnessGateway as never,
      { run: vi.fn(async (fn: () => unknown) => fn()), set: vi.fn(), get: vi.fn() } as never,
      composer as never,
      undefined,
      undefined,
      { setProcessing: vi.fn() } as never,
    );

    const outcome = await service.onExplicitRequest({ consultationId: CID, tenantId: TENANT, jobId: 'harness-doc-x', sectionKeys: ['nope'] });

    expect(outcome).toEqual({ kind: 'failed', lane: 'harness-doc', reason: 'NOTE_SECTION_UNKNOWN' });
    expect(harnessGateway.start).not.toHaveBeenCalled();
  });
});

describe('supersedeGoverningRun records the section target on the new run’s marker', () => {
  const definition = {
    id: 'wd-1',
    slug: 'arcaai-bren-consultation',
    versionNumber: 7,
    name: 'ArcaAI',
    paletteKey: 'core',
    compiledConfig: { formatVersion: 1, stages: [], checksum: 'abc' },
  };

  function dispatchService(metadata: Record<string, unknown>) {
    let row: Record<string, unknown> = { id: CID, tenantId: TENANT, doctorId: 'doc-1', version: 4, metadata };
    const svc = new ConsultationWorkflowDispatchService(
      { resolve: vi.fn() } as never,
      { findPublishedBySlug: vi.fn().mockResolvedValue(definition), findById: vi.fn().mockResolvedValue(definition) } as never,
      {
        findById: vi.fn(async () => structuredClone(row)),
        update: vi.fn().mockResolvedValue({}),
        updateWithVersion: vi.fn(async (_id: string, entity: Record<string, unknown>, expected: number) => {
          if (expected !== row.version) {
            throw new OptimisticConcurrencyException('Consultation', CID, { expectedVersion: expected, currentVersion: row.version as number });
          }
          row = { ...structuredClone(entity), version: (row.version as number) + 1 };
          return row;
        }),
      } as never,
      {
        recordRunStarted: vi.fn().mockResolvedValue({}),
        getRun: vi.fn().mockResolvedValue({ runId: 'run-open', workflowVersionId: definition.id }),
        recordRunFinished: vi.fn().mockResolvedValue({}),
        recordRunSuperseded: vi.fn().mockResolvedValue({}),
      } as never,
      { startWorkflowRun: vi.fn().mockResolvedValue({ status: 'RUNNING' }), terminateWorkflowRun: vi.fn().mockResolvedValue({}) } as never,
      { putFile: vi.fn().mockResolvedValue(undefined) } as never,
    );
    return { svc, read: () => row };
  }

  it('a section regenerate: the marker names the new run AND the sections it regenerates', async () => {
    const { svc, read } = dispatchService({ governingEngine: GOVERNED });
    const result = await svc.supersedeGoverningRun({
      consultationId: CID,
      tenantId: TENANT,
      triggerId: `refinalize:${FT}:v2:job-1`,
      sectionKeys: ['plan_of_care_current'],
    });
    expect(result.superseded).toBe(true);
    const marker = readGoverningEngineMarker(read().metadata);
    expect(marker?.workflowRunId).toBe(result.runId);
    expect(marker?.regenerateSectionKeys).toEqual(['plan_of_care_current']);
  });

  it('a whole-note supersede after a section one carries no stale section target', async () => {
    const { svc, read } = dispatchService({ governingEngine: { ...GOVERNED, regenerateSectionKeys: ['plan_of_care_current'] } });
    await svc.supersedeGoverningRun({ consultationId: CID, tenantId: TENANT, triggerId: `refinalize:${FT}:v2:job-2` });
    expect(readGoverningEngineMarker(read().metadata)).not.toHaveProperty('regenerateSectionKeys');
  });
});

describe('governing-engine marker — regenerateSectionKeys', () => {
  it('round-trips, and survives a terminal stamp that spreads the marker', () => {
    const written = withGoverningEngineMarker({}, { workflowRunId: 'run-regen', workflowDefinitionSlug: 's', regenerateSectionKeys: ['plan'] });
    const marker = readGoverningEngineMarker(written)!;
    expect(marker.regenerateSectionKeys).toEqual(['plan']);
    const stamped = readGoverningEngineMarker(withGoverningEngineMarker(written, { ...marker, runStatus: 'COMPLETED' }));
    expect(stamped?.regenerateSectionKeys).toEqual(['plan']);
  });

  it('a malformed or empty value reads as absent', () => {
    for (const value of [[], 'plan', [1, 2], null]) {
      const marker = readGoverningEngineMarker({ governingEngine: { ...GOVERNED, regenerateSectionKeys: value } });
      expect(marker).not.toHaveProperty('regenerateSectionKeys');
    }
  });
});
