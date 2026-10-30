import { describe, expect, it } from 'vitest';

import { AgenticError } from '../../types';
import { isPersonalizationError } from '../personalizationErrors';

describe('isPersonalizationError (TASK-1102 W4 D6)', () => {
  it('reads the server code from error.context.code, not the status-bucket error.code', () => {
    const error = new AgenticError('VALIDATION_ERROR', 'm', { context: { status: 400, code: 'TEMPLATE_NOT_SELECTABLE' } });
    expect(isPersonalizationError(error)).toBe(true);
    expect(isPersonalizationError(error, 'TEMPLATE_NOT_SELECTABLE')).toBe(true);
    expect(isPersonalizationError(error, 'DEPARTMENT_FIXED_AT_OPEN')).toBe(false);
  });

  it('is false for foreign codes, missing context and non-errors', () => {
    expect(isPersonalizationError(new AgenticError('VALIDATION_ERROR', 'm', { context: { code: 'SOMETHING_ELSE' } }))).toBe(false);
    expect(isPersonalizationError(new AgenticError('VALIDATION_ERROR', 'm'))).toBe(false);
    expect(isPersonalizationError(new Error('x'))).toBe(false);
    expect(isPersonalizationError(undefined)).toBe(false);
  });
});
