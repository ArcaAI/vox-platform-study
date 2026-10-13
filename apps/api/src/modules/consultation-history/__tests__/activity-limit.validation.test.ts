/**
 * The activity / history feed pages at most 100 entries. A larger `limit` is a clear 400 naming the
 * field and the maximum — never a 200 with an empty or missing `items`.
 */
import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { ConsultationActivityQuery } from '@arcaai/applications';
import { createGlobalValidationPipe } from '../../../filters/validation-violations';

const META = { type: 'query' as const, metatype: ConsultationActivityQuery, data: '' };

describe('ConsultationActivityQuery.limit through the global pipe', () => {
  it('accepts the maximum (100)', async () => {
    const out = (await createGlobalValidationPipe().transform({ limit: '100' }, META)) as ConsultationActivityQuery;
    expect(out.limit).toBe(100);
  });

  it('rejects 200 with a 400 that names limit and the maximum', async () => {
    const error = await createGlobalValidationPipe()
      .transform({ limit: '200' }, META)
      .then(() => null, (e: unknown) => e);
    expect(error).toBeInstanceOf(BadRequestException);
    const body = (error as BadRequestException).getResponse() as { message: string[] };
    expect(body.message.join(' ')).toMatch(/limit must not be greater than 100/);
  });
});
