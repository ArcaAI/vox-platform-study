import { describe, expect, it } from 'vitest';

import type { ContextKindDeclaration } from '../consultation-context-schema';

describe('ContextKindDeclaration.patientDisplay (TASK-1104)', () => {
  it('accepts the { field } marker', () => {
    const kind: ContextKindDeclaration = { key: 'encounter', primitive: 'STRUCTURED', cardinality: 'ONE', patientDisplay: { field: 'patientName' } };
    expect(kind.patientDisplay?.field).toBe('patientName');
  });
});
