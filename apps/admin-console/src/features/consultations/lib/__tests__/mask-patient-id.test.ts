import { describe, expect, it } from 'vitest';
import { maskPatientId } from '../mask-patient-id';

describe('maskPatientId', () => {
  it('shows a short prefix of a long id, never the whole of it', () => {
    expect(maskPatientId('pt_44s1x9abc')).toBe('pt_44s1…');
  });

  it('leaves an id of at most seven characters alone', () => {
    expect(maskPatientId('pt_44s1')).toBe('pt_44s1');
  });
});
