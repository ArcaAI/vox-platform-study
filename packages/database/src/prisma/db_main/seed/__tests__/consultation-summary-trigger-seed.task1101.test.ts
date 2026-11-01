/**
 * TASK-1101 (OD-1) — the SYSTEM `consultation.summaryTrigger` registry row.
 * Pins row identity (key/name/namespace/tenant), create-only `value`, no tenant rows, and the
 * registration order in seed/index.ts. The descriptor label is lane L2's; `name` must equal it.
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SYSTEM_TENANT_ID } from '../00-constants';
import { CONSULTATION_SUMMARY_TRIGGER_SETTING, seedConsultationSummaryTriggerSetting } from '../11e-consultation-summary-trigger-setting';

describe('seedConsultationSummaryTriggerSetting (TASK-1101)', () => {
  it('pins the row coordinates the registry write service looks up', () => {
    expect(CONSULTATION_SUMMARY_TRIGGER_SETTING.key).toBe('consultation.summaryTrigger');
    expect(CONSULTATION_SUMMARY_TRIGGER_SETTING.name).toBe('Note generation trigger');
    expect(CONSULTATION_SUMMARY_TRIGGER_SETTING.value).toBe('manual');
  });

  it('upserts exactly one SYSTEM registry row; update never carries value', async () => {
    const upsert = vi.fn().mockResolvedValue({});
    await seedConsultationSummaryTriggerSetting({ globalSetting: { upsert } } as never);
    expect(upsert).toHaveBeenCalledTimes(1);
    const arg = upsert.mock.calls[0]![0];
    expect(arg.where.GlobalSetting_tenantId_name_key_unique).toEqual({
      tenantId: SYSTEM_TENANT_ID,
      name: 'Note generation trigger',
      key: 'consultation.summaryTrigger',
    });
    expect(arg.create).toMatchObject({ tenantId: SYSTEM_TENANT_ID, namespace: 'registry', value: 'manual', defaultValue: 'manual' });
    expect(arg.update).not.toHaveProperty('value');
    expect(arg.update).not.toHaveProperty('tenantId');
  });

  it('is registered in seed/index.ts after seedSttDiarizationDefaultSetting', () => {
    const src = readFileSync(join(__dirname, '..', 'index.ts'), 'utf8');
    const a = src.indexOf('await seedSttDiarizationDefaultSetting(client)');
    const b = src.indexOf('await seedConsultationSummaryTriggerSetting(client)');
    expect(a).toBeGreaterThan(0);
    expect(b).toBeGreaterThan(a);
  });
});
