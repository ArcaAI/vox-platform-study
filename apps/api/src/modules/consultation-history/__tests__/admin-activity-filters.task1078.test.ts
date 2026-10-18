/**
 * TASK-1078 — `GET admin/consultations/:id/activity` validates the run and guardrail filters through
 * the global pipe; the business plane's `GET consultations/:id/history` does not admit them.
 */
import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { describe, expect, it } from 'vitest';
import { AdminConsultationActivityQuery, ConsultationActivityQuery } from '@arcaai/applications';
import { createGlobalValidationPipe } from '../../../filters/validation-violations';

async function validate<T>(metatype: new () => T, value: unknown): Promise<T> {
  return createGlobalValidationPipe().transform(plainToInstance(metatype, value), { type: 'query', metatype } as never) as Promise<T>;
}

describe('admin activity filters (TASK-1078)', () => {
  it('accepts agent / node / outcome / stopReason / guardrail', async () => {
    const query = await validate(AdminConsultationActivityQuery, {
      agent: 'soap-writer',
      node: 'finalize',
      outcome: 'failed',
      stopReason: 'length',
      guardrail: 'open',
    });
    expect(query).toMatchObject({ agent: 'soap-writer', node: 'finalize', outcome: 'failed', stopReason: 'length', guardrail: 'open' });
  });

  it('is 400 for an unknown outcome or guardrail value', async () => {
    await expect(validate(AdminConsultationActivityQuery, { outcome: 'cancelled' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(validate(AdminConsultationActivityQuery, { guardrail: 'red' })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('the business query rejects them as unknown fields', async () => {
    await expect(validate(ConsultationActivityQuery, { agent: 'soap-writer' })).rejects.toBeInstanceOf(BadRequestException);
  });
});
