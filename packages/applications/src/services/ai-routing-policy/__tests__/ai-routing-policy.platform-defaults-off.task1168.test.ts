/** TASK-1168 AC-10 / OD-11 — which customer tenants have "follow platform defaults" off, per task. */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { SYSTEM_TENANT_ID } from '@arcaai/domains';
import { AiRoutingPolicyService } from '../ai-routing-policy.service';

const FOLLOW = 'inference.platformDefaults.follow';
const TEXT = 'inference.platformDefaults.followTextGeneration';
const STT = 'inference.platformDefaults.followSpeechToText';

const setting = (tenantId: string, key: string, value: string) => ({ tenantId, key, value, resourceStatus: 'ENABLED' });

function make(opts: { roles?: string[]; tenants: { id: string; name: string }[]; settings: any[] }) {
  const tenantFindMany = vi.fn(async () => opts.tenants);
  const settingFindMany = vi.fn(async () => opts.settings);
  const databaseService = { baseClient: { tenant: { findMany: tenantFindMany }, globalSetting: { findMany: settingFindMany } } };
  const cls = { get: vi.fn((key: string) => (key === 'user' ? { id: 'u1', roles: opts.roles ?? ['SUPER_ADMIN'] } : undefined)) };
  const svc = new AiRoutingPolicyService({} as any, {} as any, {} as any, {} as any, databaseService as any, {} as any, { emit: vi.fn() } as any, cls as any);
  return { svc, tenantFindMany, settingFindMany };
}

const A = { id: 'a', name: 'Alpha' };
const B = { id: 'b', name: 'Beta' };
const C = { id: 'c', name: 'Gamma' };
const byKey = (r: { taskKey: string }[]) => Object.fromEntries(r.map((x) => [x.taskKey, x]));

describe('TASK-1168 listPlatformDefaultsOff', () => {
  it('a per-task override of off wins over a tenant-wide on; on wins over a tenant-wide off', async () => {
    const { svc } = make({
      tenants: [A, B],
      settings: [setting('a', TEXT, 'off'), setting('b', FOLLOW, 'false'), setting('b', TEXT, 'on')],
    });
    const out = byKey(await svc.listPlatformDefaultsOff());
    expect(out['text.generation']).toEqual({ taskKey: 'text.generation', count: 1, tenants: [A] });
    expect(out['stt.transcribe']).toEqual({ taskKey: 'stt.transcribe', count: 1, tenants: [B] });
    expect(out['tts.synthesize']?.tenants).toEqual([B]);
  });

  it('inherit falls to the tenant-wide value', async () => {
    const { svc } = make({ tenants: [A], settings: [setting('a', FOLLOW, 'false'), setting('a', STT, 'inherit')] });
    const out = byKey(await svc.listPlatformDefaultsOff());
    expect(out['stt.transcribe']?.count).toBe(1);
    expect(out['text.generation']?.count).toBe(1);
  });

  it('a tenant with no row falls to the SYSTEM row, then to on', async () => {
    const sysOff = make({ tenants: [A, B], settings: [setting(SYSTEM_TENANT_ID, FOLLOW, 'false'), setting('b', FOLLOW, 'true')] });
    const out = byKey(await sysOff.svc.listPlatformDefaultsOff());
    expect(out['text.generation']?.tenants).toEqual([A]);
    const none = make({ tenants: [A, B], settings: [] });
    expect((await none.svc.listPlatformDefaultsOff()).every((r) => r.count === 0 && r.tenants.length === 0)).toBe(true);
  });

  it('never lists SYSTEM, reads rows in two queries, and returns the three tasks in order', async () => {
    const { svc, tenantFindMany, settingFindMany } = make({
      tenants: [A, B, C, { id: SYSTEM_TENANT_ID, name: 'SYSTEM' }],
      settings: [setting(SYSTEM_TENANT_ID, FOLLOW, 'false')],
    });
    const out = await svc.listPlatformDefaultsOff();
    expect(out.map((r) => r.taskKey)).toEqual(['text.generation', 'stt.transcribe', 'tts.synthesize']);
    expect(out[0]?.tenants.map((t) => t.id)).toEqual(['a', 'b', 'c']);
    expect(tenantFindMany).toHaveBeenCalledTimes(1);
    expect(settingFindMany).toHaveBeenCalledTimes(1);
  });

  it('is platform-admin only', async () => {
    const { svc } = make({ roles: ['ADMIN'], tenants: [], settings: [] });
    await expect(svc.listPlatformDefaultsOff()).rejects.toBeInstanceOf(ForbiddenException);
  });
});
