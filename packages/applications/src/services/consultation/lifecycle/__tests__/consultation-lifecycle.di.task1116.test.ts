/**
 * TASK-1116 — the audio bridge and the WORM audit must reach `ConsultationLifecycleService` through
 * Nest DI.
 *
 * Both params are typed `Pick<…>`, which `tsc` emits as `Object` in `design:paramtypes`. Without an
 * explicit `@Inject(<class>)`, Nest finds no `Object` provider and `@Optional()` silently injects
 * `undefined`: pause / resume / stop / close never write their STT control command, and a close
 * never appends its `SESSION_CLOSED_*` WORM row. The TASK-1045 unit tests build the service BY
 * POSITION, so they never saw it.
 *
 * Same technique as `capture-lock/__tests__/capture-settings.di.task1105.test.ts`: this package's
 * vitest runs with `emitDecoratorMetadata: false`, so the test transpiles the real source with the
 * Nest decorator options, defines the `design:paramtypes` `tsc` would emit, and compiles a real Nest
 * testing module.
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
  HarnessAuditAction,
  ResourceStatusType,
} from '@arcaai/domains';
import { HarnessAuditService } from '../../../harness-audit';
import { StreamingAudioBridgeService } from '../../../stt/streaming/streamingAudioBridge.service';
import { ConsultationLifecycleService } from '../consultation-lifecycle.service';
import { ConsultationApprovalService } from '../consultation-approval.service';
import { ConsultationLifecycleGate } from '../consultation-lifecycle.gate';
import { ConsultationLifecycleEventPublisher } from '../lifecycle-event.publisher';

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
  HarnessAuditService,
  StreamingAudioBridgeService,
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

function closedConsultation(): ConsultationEntity {
  return new ConsultationEntity({
    id: 'c-1',
    tenantId: TENANT,
    patientId: 'patient-1',
    doctorId: 'doctor-1',
    appointmentDate: new Date('2026-11-01'),
    departmentId: null,
    parentConsultationId: null,
    metadata: null,
    status: ConsultationStatus.CLOSED_COMPLETE,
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

async function compileLifecycle() {
  Reflect.defineMetadata(
    'design:paramtypes',
    productionParamTypes('../consultation-lifecycle.service.ts', 'ConsultationLifecycleService'),
    ConsultationLifecycleService,
  );
  const audioBridge = { writeControlCommand: vi.fn().mockResolvedValue(undefined) };
  const harnessAudit = { append: vi.fn().mockResolvedValue(undefined) };
  const moduleRef = await Test.createTestingModule({
    providers: [
      ConsultationLifecycleService,
      { provide: ConsultationRepository, useValue: {} },
      { provide: ConsultationEncounterRepository, useValue: {} },
      { provide: ContextItemRepository, useValue: {} },
      { provide: ConsultationApprovalService, useValue: {} },
      { provide: ConsultationLifecycleGate, useValue: {} },
      { provide: ConsultationLifecycleEventPublisher, useValue: { publish: vi.fn() } },
      { provide: EventEmitter2, useValue: { emit: vi.fn() } },
      { provide: ClsService, useValue: { get: vi.fn(), set: vi.fn() } },
      { provide: StreamingAudioBridgeService, useValue: audioBridge },
      { provide: HarnessAuditService, useValue: harnessAudit },
    ],
  }).compile();
  // The two private paths that use the params: the STT control command and the close WORM row.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const service = moduleRef.get(ConsultationLifecycleService) as any;
  return { service, audioBridge, harnessAudit };
}

describe('ConsultationLifecycleService — the Pick<>-typed collaborators are injected by Nest', () => {
  it('a pause control command reaches StreamingAudioBridgeService', async () => {
    const { service, audioBridge } = await compileLifecycle();

    await service.sendControl(['stt-1'], 'pause', 'c-1');

    expect(audioBridge.writeControlCommand).toHaveBeenCalledWith('stt-1', 'pause');
  });

  it('a close appends the SESSION_CLOSED_COMPLETE WORM row through HarnessAuditService', async () => {
    const { service, harnessAudit } = await compileLifecycle();

    await service.appendCloseAudit(closedConsultation(), 'doctor-1', 'doctor-1');

    expect(harnessAudit.append).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: TENANT, consultationId: 'c-1', action: HarnessAuditAction.SESSION_CLOSED_COMPLETE }),
    );
  });
});
