/**
 * TASK-1101 AZ1 (AC-12) — the tenant-tier summary-trigger routes: exact gate set, constant key,
 * tenant scope pinned, department-limited callers refused BEFORE any write.
 */
import 'reflect-metadata';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { describe, expect, it, vi } from 'vitest';
import { API_KEY_FORBIDDEN, CONSULTATION_SUMMARY_TRIGGER_KEY, PERMISSION_MODE_KEY, REQUIRED_PERMISSIONS_KEY } from '@arcaai/applications';
import { SettingsSummaryTriggerController } from '../settings-summary-trigger.controller';
import { PutSummaryTriggerSettingRequest } from '../dto/summary-trigger-setting.dto';

const TENANT = '11111111-1111-1111-1111-111111111111';

function build(opts: { guardRejects?: boolean } = {}) {
  const calls: string[] = [];
  const effective = {
    resolveEffective: vi.fn(async () => ({ key: CONSULTATION_SUMMARY_TRIGGER_KEY, tier: 'global-kv', value: 'manual', sourceScope: 'system' })),
  };
  const writeService = {
    getBackingRowVersion: vi.fn(async () => 0),
    write: vi.fn(async (_k: string, v: unknown) => {
      calls.push('write');
      return { version: 1, key: CONSULTATION_SUMMARY_TRIGGER_KEY, tier: 'global-kv', value: v, scope: 'tenant' };
    }),
    reset: vi.fn(async () => {
      calls.push('reset');
      return { key: CONSULTATION_SUMMARY_TRIGGER_KEY, tier: 'global-kv', scope: 'tenant', removed: true };
    }),
  };
  const guard = {
    assertMayManageTenantTier: vi.fn(async () => {
      calls.push('guard');
      if (opts.guardRejects) throw new Error('DEPARTMENT_ADMIN_SCOPE');
    }),
  };
  const cls = { get: vi.fn((k: string) => (k === 'tenantId' ? TENANT : k === 'user' ? { id: 'u', tenantId: TENANT, roles: [] } : undefined)) };
  const controller = new SettingsSummaryTriggerController(cls as never, effective as never, writeService as never, guard as never);
  return { controller, effective, writeService, guard, calls };
}

const proto = SettingsSummaryTriggerController.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
const pairs = (t: object) =>
  ((Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, t) ?? []) as Array<{ action: string; subject: string }>).map((p) => `${p.action}:${p.subject}`).sort();

describe('SettingsSummaryTriggerController (TASK-1101 AZ1)', () => {
  it('GET is any-of read:GlobalSetting / manage:Agent / manage:WorkflowDefinition', () => {
    expect(Reflect.getMetadata(PERMISSION_MODE_KEY, proto.getSetting)).toBe('OR');
    expect(pairs(proto.getSetting)).toEqual(['manage:Agent', 'manage:WorkflowDefinition', 'read:GlobalSetting']);
  });

  it('PUT and DELETE are any-of manage:GlobalSetting / manage:Agent / manage:WorkflowDefinition', () => {
    for (const handler of [proto.putSetting, proto.resetSetting]) {
      expect(Reflect.getMetadata(PERMISSION_MODE_KEY, handler)).toBe('OR');
      expect(pairs(handler)).toEqual(['manage:Agent', 'manage:GlobalSetting', 'manage:WorkflowDefinition']);
    }
  });

  it('refuses API keys at class level', () => {
    expect(Reflect.getMetadata(API_KEY_FORBIDDEN, SettingsSummaryTriggerController)).toBe(true);
  });

  it('the request DTO admits only mode (+ expectedVersion): no key, no scope', async () => {
    const ok = plainToInstance(PutSummaryTriggerSettingRequest, { mode: 'auto_on_stop' });
    expect(await validate(ok, { whitelist: true, forbidNonWhitelisted: true })).toHaveLength(0);
    const bad = plainToInstance(PutSummaryTriggerSettingRequest, { mode: 'auto_on_stop', scope: 'system', key: 'x' });
    expect((await validate(bad, { whitelist: true, forbidNonWhitelisted: true })).map((e) => e.property).sort()).toEqual(['key', 'scope']);
    const wrongMode = plainToInstance(PutSummaryTriggerSettingRequest, { mode: 'sometimes' });
    expect(await validate(wrongMode, { whitelist: true, forbidNonWhitelisted: true })).not.toHaveLength(0);
  });

  it('PUT asserts the tenant tier first, then writes the constant key at tenant scope', async () => {
    const { controller, writeService, calls } = build();
    await controller.putSetting({ mode: 'auto_on_stop' } as never, 4);
    expect(calls).toEqual(['guard', 'write']);
    expect(writeService.write).toHaveBeenCalledWith(CONSULTATION_SUMMARY_TRIGGER_KEY, 'auto_on_stop', { scope: 'tenant', expectedVersion: 4 });
  });

  it('PUT omits expectedVersion on a first write and lets the body token serve as fallback', async () => {
    const first = build();
    await first.controller.putSetting({ mode: 'manual' } as never, undefined);
    expect(first.writeService.write).toHaveBeenCalledWith(CONSULTATION_SUMMARY_TRIGGER_KEY, 'manual', { scope: 'tenant' });
    const body = build();
    await body.controller.putSetting({ mode: 'manual', expectedVersion: 2 } as never, undefined);
    expect(body.writeService.write).toHaveBeenCalledWith(CONSULTATION_SUMMARY_TRIGGER_KEY, 'manual', { scope: 'tenant', expectedVersion: 2 });
  });

  it('a department-limited caller is refused before any write or reset', async () => {
    const { controller, writeService } = build({ guardRejects: true });
    await expect(controller.putSetting({ mode: 'manual' } as never, undefined)).rejects.toThrow('DEPARTMENT_ADMIN_SCOPE');
    await expect(controller.resetSetting()).rejects.toThrow('DEPARTMENT_ADMIN_SCOPE');
    expect(writeService.write).not.toHaveBeenCalled();
    expect(writeService.reset).not.toHaveBeenCalled();
  });

  it('DELETE resets the constant key at tenant scope', async () => {
    const { controller, writeService, calls } = build();
    await controller.resetSetting();
    expect(calls).toEqual(['guard', 'reset']);
    expect(writeService.reset).toHaveBeenCalledWith(CONSULTATION_SUMMARY_TRIGGER_KEY, { scope: 'tenant' });
  });

  it('GET returns the effective mode with source and the TENANT row version', async () => {
    const { controller, writeService } = build();
    writeService.getBackingRowVersion.mockResolvedValue(3);
    const res = await controller.getSetting();
    expect(writeService.getBackingRowVersion).toHaveBeenCalledWith(CONSULTATION_SUMMARY_TRIGGER_KEY, 'tenant');
    expect(res).toEqual({ mode: 'manual', source: 'system', version: 3 });
  });
});
