import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { GuardrailMetricsEvaluationListQuery, GuardrailMetricsWindowQuery, GuardrailPostureQuery } from '../dto';

/** Seeded tenants carry structured ids that are not RFC UUIDs, and the tenant picker sends them. */
const SEEDED = ['00000000-0000-0000-0000-000000000000', '50000000-0000-0000-0000-000000000000', '50000000-0000-0000-0000-000000000001'];
const QUERIES = [GuardrailMetricsWindowQuery, GuardrailMetricsEvaluationListQuery, GuardrailPostureQuery];

describe.each(QUERIES)('TASK-1163 tenantId on %o', (Query) => {
  const errorsFor = (tenantId: string) => validate(plainToInstance(Query, { tenantId }) as object);

  it.each(SEEDED)('accepts the seeded tenant id %s', async (tenantId) => {
    expect(await errorsFor(tenantId)).toEqual([]);
  });

  it('accepts a generated tenant id', async () => {
    expect(await errorsFor('01a17699-5b71-7087-83b1-2bb420751449')).toEqual([]);
  });

  it.each(['not-a-uuid', '50000000-0000-0000-0000', "' OR 1=1 --"])('refuses %s', async (tenantId) => {
    expect(await errorsFor(tenantId)).toHaveLength(1);
  });
});
