/**
 * TASK-1166 local e2e finding: seeded platform rows use deterministic ids such as
 * `87000000-0000-0000-0000-000000000001`, which carry no RFC version digit. A strict
 * `@IsUUID()` refused them, so a seeded built-in provider could not be registered from or
 * switched off. Ids are validated as 36-character hyphenated hex (`IsUUID('loose')`).
 */
import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { RegisterFromProviderRequest } from '../../ai-model/dto/register-from-provider.request';
import { SetTenantAiOptOutRequest } from '../dto/set-tenant-ai-opt-out.request';

const SEEDED = '87000000-0000-0000-0000-000000000001';

const idErrors = async (cls: new () => object, body: object, field: string) => {
  const errors = await validate(plainToInstance(cls, body) as object);
  return errors.filter((e) => e.property === field);
};

describe('TASK-1166 — seeded platform ids are accepted', () => {
  it('register-from-provider accepts a seeded connection id', async () => {
    expect(
      await idErrors(RegisterFromProviderRequest, { connectionId: SEEDED, models: [{ wireModelId: 'm', contextLength: 4096 }] }, 'connectionId'),
    ).toEqual([]);
  });

  it('opt-out accepts a seeded connection id and a seeded model id', async () => {
    expect(await idErrors(SetTenantAiOptOutRequest, { connectionId: SEEDED, optedOut: true }, 'connectionId')).toEqual([]);
    expect(await idErrors(SetTenantAiOptOutRequest, { modelId: SEEDED, optedOut: true }, 'modelId')).toEqual([]);
  });

  it('still refuses something that is not an id', async () => {
    expect(await idErrors(SetTenantAiOptOutRequest, { connectionId: 'ollama', optedOut: true }, 'connectionId')).not.toEqual([]);
  });
});
