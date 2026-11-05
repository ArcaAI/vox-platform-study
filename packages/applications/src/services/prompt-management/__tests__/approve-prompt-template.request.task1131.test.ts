/**
 * TASK-1131 AC-11 — `ApprovePromptTemplateRequest.override`, through the REAL class-validator.
 * The global pipe runs `transform + whitelist + forbidNonWhitelisted`, so each field must be declared.
 */
import { describe, expect, it } from 'vitest';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ApprovePromptTemplateRequest } from '../dto/approve-prompt-template.request';

const REASON = 'Reviewed by clinical lead; the judge misread a date rule.';

async function check(data: Record<string, unknown>) {
  const instance = plainToInstance(ApprovePromptTemplateRequest, data);
  const errors = await validate(instance, { whitelist: true, forbidNonWhitelisted: true, forbidUnknownValues: true });
  return { instance, valid: errors.length === 0 };
}

describe('ApprovePromptTemplateRequest.override', () => {
  it('is optional: a plain approve still validates', async () => {
    expect((await check({ reason: 'ok', expectedVersion: 2 })).valid).toBe(true);
  });

  it('accepts a reason and a password', async () => {
    expect((await check({ override: { reason: REASON, password: 'secret' } })).valid).toBe(true);
  });

  it('trims the reason before measuring it', async () => {
    const { instance, valid } = await check({ override: { reason: `   ${REASON}   `, password: 'secret' } });
    expect(valid).toBe(true);
    expect(instance.override?.reason).toBe(REASON);
  });

  it.each([
    ['blank', ''],
    ['whitespace', ' '.repeat(40)],
    ['19 characters', 'x'.repeat(19)],
    ['19 characters padded past 20', `  ${'x'.repeat(19)}  `],
    ['over the limit', 'x'.repeat(501)],
  ])('refuses a reason that is %s', async (_label, reason) => {
    expect((await check({ override: { reason, password: 'secret' } })).valid).toBe(false);
  });

  it.each([
    ['no reason', { password: 'secret' }],
    ['no password', { reason: REASON }],
    ['an empty password', { reason: REASON, password: '' }],
    ['an undeclared field', { reason: REASON, password: 'secret', skipScreen: true }],
  ])('refuses %s', async (_label, override) => {
    expect((await check({ override })).valid).toBe(false);
  });

  it('refuses an override that is not an object', async () => {
    expect((await check({ override: 'please' })).valid).toBe(false);
  });
});
