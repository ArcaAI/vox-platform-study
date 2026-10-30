import { describe, expect, it } from 'vitest';

import {
  DEPARTMENT_SOURCE_METADATA_KEY,
  DOCUMENT_TEMPLATE_OVERRIDE_METADATA_KEY,
  readDepartmentSource,
  readDocumentTemplateOverride,
  withDepartmentSource,
  withDocumentTemplateOverride,
} from '../consultation-markers';

// TASK-1102 stage C: the two consultation markers (D-W0-2 a′, OD-5 a).
describe('departmentSource marker', () => {
  it('round-trips and preserves every other metadata key', () => {
    const metadata = withDepartmentSource({ clientKey: 'kept' }, 'default');

    expect(metadata).toEqual({ clientKey: 'kept', [DEPARTMENT_SOURCE_METADATA_KEY]: 'default' });
    expect(readDepartmentSource(metadata)).toBe('default');
  });

  it('reads absent or malformed values as null', () => {
    expect(readDepartmentSource(null)).toBeNull();
    expect(readDepartmentSource([])).toBeNull();
    expect(readDepartmentSource({ [DEPARTMENT_SOURCE_METADATA_KEY]: 'guessed' })).toBeNull();
    expect(readDepartmentSource({ [DEPARTMENT_SOURCE_METADATA_KEY]: 7 })).toBeNull();
  });
});

describe('documentTemplateOverride marker', () => {
  it('sets a choice with who set it and when, preserving other keys', () => {
    const metadata = withDocumentTemplateOverride({ other: 1 }, 'arcaai-gen-soap-revisit', 'user-42', '2026-10-30T00:00:00.000Z');

    expect(metadata).toEqual({
      other: 1,
      [DOCUMENT_TEMPLATE_OVERRIDE_METADATA_KEY]: {
        slug: 'arcaai-gen-soap-revisit',
        setBy: 'user-42',
        setAt: '2026-10-30T00:00:00.000Z',
      },
    });
    expect(readDocumentTemplateOverride(metadata)).toEqual({
      slug: 'arcaai-gen-soap-revisit',
      setBy: 'user-42',
      setAt: '2026-10-30T00:00:00.000Z',
    });
  });

  it('null clears the choice and keeps other keys', () => {
    const set = withDocumentTemplateOverride({ other: 1 }, 'x', 'u');
    const cleared = withDocumentTemplateOverride(set, null, 'u');

    expect(cleared).toEqual({ other: 1 });
    expect(readDocumentTemplateOverride(cleared)).toBeNull();
  });

  it('reads an empty or malformed slug as absent', () => {
    expect(readDocumentTemplateOverride({ [DOCUMENT_TEMPLATE_OVERRIDE_METADATA_KEY]: { slug: '' } })).toBeNull();
    expect(readDocumentTemplateOverride({ [DOCUMENT_TEMPLATE_OVERRIDE_METADATA_KEY]: 'slug' })).toBeNull();
    expect(readDocumentTemplateOverride(undefined)).toBeNull();
  });
});
