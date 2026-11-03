/** TASK-1124 — the admin write side validates flag rules with the same parser the resolver reads with. */
import { describe, expect, it } from 'vitest';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AsrProfileRequest } from '../dto';

describe('AsrProfileRequest — criticalTermFlags', () => {
  it('accepts well-formed rules', async () => {
    const dto = plainToInstance(AsrProfileRequest, { criticalTermFlags: { quantityBands: [{ id: 'w', units: ['kg'], min: 0.1, max: 300 }] } });
    expect(await validate(dto)).toHaveLength(0);
  });

  it.each([[{ bogus: 1 }], [{ script: { minRunLetters: 0 } }], ['x']])('rejects %j', async (value) => {
    const errors = await validate(plainToInstance(AsrProfileRequest, { criticalTermFlags: value }));
    expect(errors.map((e) => e.property)).toEqual(['criticalTermFlags']);
  });
});
