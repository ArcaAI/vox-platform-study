import { describe, expect, it } from 'vitest';

import { BadRequestError, ClinicianRequiredError, ConflictError, PermissionError, fromResponse, isPersonalizationError } from '../errors';
import { PERSONALIZATION_ERROR_CODES } from '../../types/personalization';

async function errorFor(status: number, code: string): Promise<unknown> {
  const response = new Response(JSON.stringify({ message: 'm', code }), { status, headers: { 'content-type': 'application/json' } });
  return fromResponse(response, await response.clone().json());
}

describe('personalization error codes (TASK-1102)', () => {
  it.each([
    [400, 'TEMPLATE_NOT_SELECTABLE', BadRequestError],
    [400, 'DEPARTMENT_NOT_ASSIGNED', BadRequestError],
    [400, 'WORKFLOW_NOT_IN_DEPARTMENT', BadRequestError],
    [400, 'CLINICIAN_REQUIRED', BadRequestError],
    [403, 'DEPARTMENT_ADMIN_SCOPE', PermissionError],
    [403, 'TEMPLATE_CHOICE_NOT_ALLOWED', PermissionError],
    [409, 'TEMPLATE_CHANGE_REQUIRES_FULL_REGENERATE', ConflictError],
    [409, 'CONSULTATION_APPROVED', ConflictError],
    [409, 'DEPARTMENT_FIXED_AT_OPEN', ConflictError],
    [409, 'WORKFLOW_DEFAULT_IN_USE', ConflictError],
  ])('%i %s keeps its code on the typed class', async (status, code, Class) => {
    const error = await errorFor(status, code);
    expect(error).toBeInstanceOf(Class);
    expect((error as BadRequestError).code).toBe(code);
    expect(isPersonalizationError(error)).toBe(true);
    expect(isPersonalizationError(error, code as never)).toBe(true);
  });

  it('isPersonalizationError is false for foreign codes, other codes and non-errors', async () => {
    expect(isPersonalizationError(await errorFor(409, 'EXTERNAL_REF_CONFLICT'))).toBe(false);
    expect(isPersonalizationError(await errorFor(400, 'TEMPLATE_NOT_SELECTABLE'), 'CLINICIAN_REQUIRED')).toBe(false);
    expect(isPersonalizationError(new Error('x'))).toBe(false);
    expect(isPersonalizationError(undefined)).toBe(false);
  });

  it('recognises the local ClinicianRequiredError (W4 D7)', () => {
    const error = new ClinicianRequiredError('documentTemplates.preferences.list');
    expect(isPersonalizationError(error)).toBe(true);
    expect(isPersonalizationError(error, 'CLINICIAN_REQUIRED')).toBe(true);
    expect(isPersonalizationError(error, 'TEMPLATE_NOT_SELECTABLE')).toBe(false);
  });

  it('re-exports the shared vocabulary', () => {
    expect(PERSONALIZATION_ERROR_CODES).toContain('TEMPLATE_NOT_SELECTABLE');
  });
});
