/**
 * TASK-1116 — every `@Optional()` param typed `Pick<SomeClass, …>` must name its provider with
 * `@Inject(SomeClass)`.
 *
 * A `Pick<>` param emits `Object` in `design:paramtypes`; with no `@Inject`, Nest finds no `Object`
 * provider and `@Optional()` injects `undefined` in production — silently. Unit tests that build the
 * service BY POSITION never see it.
 *
 * This package's vitest runs with `emitDecoratorMetadata: false`, so (as in
 * `consultation/capture-lock/__tests__/capture-settings.di.task1105.test.ts`) the test transpiles the
 * real source with the Nest decorator options, defines the `design:paramtypes` `tsc` would emit, and
 * compiles a real Nest testing module in which every resolvable dependency is a stub.
 */
import 'reflect-metadata';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ClsService } from 'nestjs-cls';
import * as domains from '@arcaai/domains';
import { SecretsService } from '../baseServices/_meta/secrets';
import { ConfigResolver } from '../config-resolver';
import { HarnessGatewayService } from '../consultation/harness/harness-gateway.service';
import { HarnessInternalService } from '../consultation/harness/harness-internal.service';
import { EncounterRefinalizeService } from '../consultation/workflow-dispatch/encounter-refinalize.service';
import { NotificationFanoutPublisher } from '../notification/notification-fanout';
import { ConsultationNoteNotifier } from '../notification/producers/consultation-note.notifier';
import { NotificationRetentionService } from '../notification/retention/notification-retention.service';
import { EffectiveSettingsService } from '../settings-registry/effective-settings.service';
import { TenantSettingsService } from '../settings-registry/tenant-settings.service';

/** Runtime classes a `design:paramtypes` guard can resolve to; anything else (an interface, `Pick`) is `Object`. */
const RUNTIME_CLASSES: Record<string, unknown> = {
  ...(domains as Record<string, unknown>),
  EventEmitter2,
  ClsService,
  SecretsService,
  ConfigResolver,
  HarnessGatewayService,
  HarnessInternalService,
  NotificationFanoutPublisher,
  EffectiveSettingsService,
  TenantSettingsService,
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

/**
 * Compiles `target` with a stub for every token Nest would ask for (the explicit `@Inject` token where
 * there is one, else the emitted class), and answers what the instance holds in `field`.
 */
async function injected(target: new (...args: never[]) => object, file: string, field: string, provider: unknown) {
  const paramTypes = productionParamTypes(file, target.name);
  Reflect.defineMetadata('design:paramtypes', paramTypes, target);
  const selfDeclared: Array<{ index: number; param: unknown }> = Reflect.getMetadata('self:paramtypes', target) ?? [];
  const tokens = paramTypes.map((type, index) => selfDeclared.find((d) => d.index === index)?.param ?? type);
  const stub = { stub: true };
  const providers = [...new Set(tokens.filter((token) => token !== Object))].map((token) => ({
    provide: token as never,
    useValue: token === provider ? stub : {},
  }));
  const moduleRef = await Test.createTestingModule({ providers: [target, ...providers] }).compile();
  return { value: (moduleRef.get(target) as Record<string, unknown>)[field], stub };
}

describe('@Optional() Pick<> params reach their providers through Nest DI', () => {
  it.each([
    ['ConsultationNoteNotifier.settings', ConsultationNoteNotifier, '../notification/producers/consultation-note.notifier.ts', 'settings', TenantSettingsService],
    ['NotificationRetentionService.settings', NotificationRetentionService, '../notification/retention/notification-retention.service.ts', 'settings', TenantSettingsService],
    ['NotificationRetentionService.fanout', NotificationRetentionService, '../notification/retention/notification-retention.service.ts', 'fanout', NotificationFanoutPublisher],
    ['EncounterRefinalizeService.composer', EncounterRefinalizeService, '../consultation/workflow-dispatch/encounter-refinalize.service.ts', 'composer', HarnessInternalService],
  ] as const)('%s is the provided instance, not undefined', async (_label, target, file, field, provider) => {
    const { value, stub } = await injected(target as never, file, field, provider);

    expect(value).toBe(stub);
  });
});
