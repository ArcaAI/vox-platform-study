/**
 * TASK-1188 — an engine may link an EXISTING SYSTEM connection, and the seeded connection ids are
 * reserved-prefix UUIDs (`87000000-…`) that are not RFC v4/v5. `@IsUUID()` rejected them with 400
 * "connectionId must be a UUID" (found by the TASK-1184 lab), closing the operator path to register
 * an engine on a seeded connection. `@IsUUID('loose')` is the house precedent (`set-tenant-ai-opt-out.request.ts`).
 */
import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { RegisterInferenceEngineRequest } from '../dto/inference-engine.dto';

const connectionIdErrors = async (connectionId: string) => {
  const dto = plainToInstance(RegisterInferenceEngineRequest, { connectionId });
  const errors = await validate(dto);
  return errors.filter((e) => e.property === 'connectionId');
};

describe('RegisterInferenceEngineRequest.connectionId', () => {
  it('accepts a seeded reserved-prefix connection id', async () => {
    expect(await connectionIdErrors('87000000-0000-0000-0000-0000000000c5')).toEqual([]);
  });

  it('accepts a UUIDv7 connection id', async () => {
    expect(await connectionIdErrors('019a8f3e-7c21-7d4b-9a1e-2b3c4d5e6f70')).toEqual([]);
  });

  it('still rejects a non-UUID', async () => {
    expect(await connectionIdErrors('not-a-uuid')).toHaveLength(1);
  });
});
