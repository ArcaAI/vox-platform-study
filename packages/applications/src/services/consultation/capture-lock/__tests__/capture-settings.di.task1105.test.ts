/**
 * TASK-1105 e2e fix — the capture-lock settings must reach their readers through Nest DI.
 *
 * Every other TASK-1105 unit test builds `ConsultationCaptureLockService` and
 * `ConsultationLifecycleService` BY POSITION, which proves nothing about Nest DI. At runtime Nest
 * resolves a constructor param from `design:paramtypes` (what `tsc` emits) overridden by any explicit
 * `@Inject(token)`. A param typed `Pick<EffectiveSettingsService, 'resolveEffective'>` emits `Object`;
 * with `@Optional()` and no `@Inject`, Nest silently injects `undefined`, every setting read falls
 * back to the code default, and a tenant that switched `consultation.capture.exclusive` /
 * `consultation.capture.stopIsFinal` on is served "off" (the e2e symptom: no `capture` block, start on
 * STOPPED answered 200).
 *
 * This package's vitest runs with `emitDecoratorMetadata: false`, so — like
 * `ai-model/__tests__/aiModel.service.di.task1019.test.ts` — the test transpiles the real source with
 * the Nest decorator options, defines the `design:paramtypes` `tsc` would emit, and compiles a real
 * Nest testing module.
 */
import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ClsService } from 'nestjs-cls';
import {
  ConsultationEncounterRepository,
  ConsultationEntity,
  ConsultationProcessing,
  ConsultationRepository,
  ConsultationStatus,
  ContextItemRepository,
  ResourceStatusType,
} from '@arcaai/domains';
import { EffectiveSettingsService } from '../../../settings-registry/effective-settings.service';
import {
  CONSULTATION_CAPTURE_EXCLUSIVE_KEY,
  CONSULTATION_CAPTURE_STOP_IS_FINAL_KEY,
} from '../../../settings-registry/descriptors/consultation-lifecycle.descriptors';
import { ConsultationCaptureLockService } from '../consultation-capture-lock.service';
import { ConsultationLifecycleService } from '../../lifecycle/consultation-lifecycle.service';
import { ConsultationApprovalService } from '../../lifecycle/consultation-approval.service';
import { ConsultationLifecycleGate } from '../../lifecycle/consultation-lifecycle.gate';
import { ConsultationLifecycleEventPublisher } from '../../lifecycle/lifecycle-event.publisher';

const TENANT = '01a19799-2b26-7473-bd23-ba2a19c647e1';

/** The runtime classes a `design:paramtypes` guard can resolve to; anything else (an interface, `Pick`) is `Object`. */
const RUNTIME_CLASSES: Record<string, unknown> = {
  ConsultationRepository,
  ConsultationEncounterRepository,
  ContextItemRepository,
  ConsultationApprovalService,
  ConsultationLifecycleGate,
  ConsultationLifecycleEventPublisher,
  EventEmitter2,
  ClsService,
  EffectiveSettingsService,
};

/** The constructor `design:paramtypes` that `tsc` (emitDecoratorMetadata) emits for `className` in `file`. */
function productionParamTypes(file: string, className: string): unknown[] {
  const source = readFileSync(join(__dirname, file), 'utf8');
  const out = ts.transpileModule(source, {
    compilerOptions: {
      experimentalDecorators: true,
      emitDecoratorMetadata: true,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2021,
    },
  }).outputText;
  const decorate = out.slice(out.lastIndexOf(`exports.${className} = ${className}`));
  const match = /__metadata\("design:paramtypes", \[([\s\S]*?)\]\)/.exec(decorate);
  if (!match) throw new Error(`no design:paramtypes emitted for ${className}`);
  return match[1].split(/,\s*(?=typeof \(|Object\b)/).map((entry) => {
    const guarded = /typeof \(_\w+ = typeof (?:\w+\.)?(\w+) !==/.exec(entry);
    const name = guarded ? guarded[1] : entry.trim().replace(/^\w+\./, '');
    return RUNTIME_CLASSES[name] ?? Object;
  });
}

/** A tenant row of `key` written at runtime: the effective read answers `true` from the tenant tier. */
function tenantSettings(keys: string[]) {
  return {
    resolveEffective: vi.fn(async (key: string, ctx: { tenantId?: string | null }) => ({
      key,
      value: keys.includes(key) && ctx.tenantId === TENANT,
      sourceScope: keys.includes(key) ? 'tenant' : 'code-default',
    })),
  };
}

function stoppedConsultation(): ConsultationEntity {
  return new ConsultationEntity({
    id: 'c-1',
    tenantId: TENANT,
    patientId: 'patient-1',
    doctorId: 'doctor-1',
    appointmentDate: new Date('2026-11-01'),
    departmentId: null,
    parentConsultationId: null,
    metadata: null,
    status: ConsultationStatus.STOPPED,
    processing: ConsultationProcessing.IDLE,
    degradedReasons: [],
    currentEncounterSeq: 1,
    recordingCursorMs: 0,
    createdAt: new Date('2026-11-01T00:00:00Z'),
    updatedAt: new Date('2026-11-01T00:00:00Z'),
    createdBy: 'doctor-1',
    updatedBy: null,
    resourceStatus: ResourceStatusType.ENABLED,
    resourceStatusUpdatedAt: null,
    resourceStatusUpdatedBy: null,
    metaData: undefined,
    version: 1,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any);
}

describe('ConsultationCaptureLockService — EffectiveSettingsService is injected by Nest', () => {
  it('a tenant that switched consultation.capture.exclusive on resolves exclusive: true', async () => {
    Reflect.defineMetadata(
      'design:paramtypes',
      productionParamTypes('../consultation-capture-lock.service.ts', 'ConsultationCaptureLockService'),
      ConsultationCaptureLockService,
    );
    const settings = tenantSettings([CONSULTATION_CAPTURE_EXCLUSIVE_KEY]);
    const moduleRef = await Test.createTestingModule({
      providers: [ConsultationCaptureLockService, { provide: EffectiveSettingsService, useValue: settings }],
    }).compile();

    const policy = await moduleRef.get(ConsultationCaptureLockService).resolvePolicy(TENANT);

    expect(settings.resolveEffective).toHaveBeenCalledWith(CONSULTATION_CAPTURE_EXCLUSIVE_KEY, { tenantId: TENANT });
    expect(policy.exclusive).toBe(true);
  });
});

describe('ConsultationLifecycleService — EffectiveSettingsService is injected by Nest', () => {
  it('a tenant that switched consultation.capture.stopIsFinal on gets 409 CONSULTATION_STOP_FINAL on start from STOPPED', async () => {
    Reflect.defineMetadata(
      'design:paramtypes',
      productionParamTypes('../../lifecycle/consultation-lifecycle.service.ts', 'ConsultationLifecycleService'),
      ConsultationLifecycleService,
    );
    const settings = tenantSettings([CONSULTATION_CAPTURE_STOP_IS_FINAL_KEY]);
    const consultations = { findByIdOrNull: vi.fn().mockResolvedValue(stoppedConsultation()), updateWithVersion: vi.fn() };
    const moduleRef = await Test.createTestingModule({
      providers: [
        ConsultationLifecycleService,
        { provide: ConsultationRepository, useValue: consultations },
        { provide: ConsultationEncounterRepository, useValue: { findBySeq: vi.fn(), update: vi.fn() } },
        { provide: ContextItemRepository, useValue: {} },
        { provide: ConsultationApprovalService, useValue: {} },
        { provide: ConsultationLifecycleGate, useValue: {} },
        { provide: ConsultationLifecycleEventPublisher, useValue: { publish: vi.fn() } },
        { provide: EventEmitter2, useValue: { emit: vi.fn() } },
        {
          provide: ClsService,
          useValue: { get: vi.fn((key: string) => (key === 'tenantId' ? TENANT : key === 'user' ? { id: 'doctor-1' } : undefined)), set: vi.fn() },
        },
        { provide: EffectiveSettingsService, useValue: settings },
      ],
    }).compile();

    const error = await moduleRef
      .get(ConsultationLifecycleService)
      .start('c-1')
      .then(
        () => undefined,
        (e: unknown) => e as { getResponse(): unknown },
      );

    expect(settings.resolveEffective).toHaveBeenCalledWith(CONSULTATION_CAPTURE_STOP_IS_FINAL_KEY, expect.objectContaining({ tenantId: TENANT }));
    expect(error?.getResponse()).toMatchObject({ code: 'CONSULTATION_STOP_FINAL', status: 'STOPPED' });
    expect(consultations.updateWithVersion).not.toHaveBeenCalled();
  });
});
