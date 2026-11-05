/**
 * TASK-1150 — the SYSTEM `inference.egress.allowedPrivateHosts` row. The key is `failMode: closed`,
 * so with no row the registry read raises. Pins row identity, create-only `value`, seed
 * registration, and that the migration writes the same row for databases already seeded.
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SYSTEM_TENANT_ID } from '../00-constants';
import { INFERENCE_EGRESS_PRIVATE_HOSTS_SETTING, seedInferenceEgressSetting } from '../11f-inference-egress-setting';

const LABEL = 'Tenant self-hosted inference: approved private hosts';

describe('seedInferenceEgressSetting (TASK-1150)', () => {
  it('upserts one SYSTEM registry row holding an empty list; update never carries value', async () => {
    const upsert = vi.fn().mockResolvedValue({});
    await seedInferenceEgressSetting({ globalSetting: { upsert } } as never);
    expect(upsert).toHaveBeenCalledTimes(1);
    const arg = upsert.mock.calls[0]![0];
    expect(arg.where.GlobalSetting_tenantId_name_key_unique).toEqual({
      tenantId: SYSTEM_TENANT_ID,
      name: LABEL,
      key: 'inference.egress.allowedPrivateHosts',
    });
    expect(arg.create).toMatchObject({ tenantId: SYSTEM_TENANT_ID, namespace: 'registry', value: '[]', dataType: 'Array' });
    expect(arg.update).not.toHaveProperty('value');
  });

  it('is registered in seed/index.ts', () => {
    const src = readFileSync(join(__dirname, '..', 'index.ts'), 'utf8');
    expect(src).toContain('await seedInferenceEgressSetting(client)');
  });

  it('has a create-only migration with the same coordinates', () => {
    const sql = readFileSync(join(__dirname, '..', '..', 'migrations', '20261105160000_task_1150_inference_egress_setting', 'migration.sql'), 'utf8');
    expect(sql).toContain(INFERENCE_EGRESS_PRIVATE_HOSTS_SETTING.key);
    expect(sql).toContain(LABEL);
    expect(sql).toMatch(/ON CONFLICT[\s\S]*DO NOTHING/);
  });
});
