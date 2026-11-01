/**
 * TASK-1115 T2 — `extractUserIdentityName`.
 *
 * Same contract as `extractUserIdentityValue`: strings are returned UNTOUCHED (normalisation and
 * refusal are the service's decision), and every other shape reads as absent. `undefined` means
 * "this request names no clinician name", and the planes then pass no `name` at all (AC-10).
 */

import { describe, expect, it } from 'vitest';
import type { UserIdentityBinding } from '../../../consultation-context-schema/context-schema-definition';
import { extractUserIdentityName } from '../extract-user-identity-value';

const BINDING: UserIdentityBinding = {
  kindKey: 'context',
  field: 'consultant_id',
  firstNameField: 'first_name',
  lastNameField: 'last_name',
};

describe('extractUserIdentityName', () => {
  it('returns both parts when both are strings', () => {
    expect(extractUserIdentityName({ context: { consultant_id: 'DR-1', first_name: 'Ada', last_name: 'Lovelace' } }, BINDING)).toEqual({
      firstName: 'Ada',
      lastName: 'Lovelace',
    });
  });

  it('returns only the part that was sent, with no key for the other', () => {
    const name = extractUserIdentityName({ context: { first_name: 'Ada' } }, BINDING);
    expect(name).toEqual({ firstName: 'Ada' });
    expect(Object.keys(name!)).toEqual(['firstName']);
  });

  it('does not trim or touch the value — the service owns normalisation', () => {
    expect(extractUserIdentityName({ context: { first_name: '  Ada ', last_name: '' } }, BINDING)).toEqual({ firstName: '  Ada ', lastName: '' });
  });

  it('is undefined when neither part is present', () => {
    expect(extractUserIdentityName({ context: { consultant_id: 'DR-1' } }, BINDING)).toBeUndefined();
  });

  it('treats a non-string part as absent', () => {
    expect(extractUserIdentityName({ context: { first_name: 42, last_name: { x: 1 } } }, BINDING)).toBeUndefined();
    expect(extractUserIdentityName({ context: { first_name: null, last_name: 'Lovelace' } }, BINDING)).toEqual({ lastName: 'Lovelace' });
  });

  it('is undefined when the binding declares no name field (frozen TASK-950 binding)', () => {
    expect(
      extractUserIdentityName({ context: { first_name: 'Ada', last_name: 'Lovelace' } }, { kindKey: 'context', field: 'consultant_id' }),
    ).toBeUndefined();
  });

  it('is undefined for a missing payload, a wrong kind or an array kind', () => {
    expect(extractUserIdentityName(undefined, BINDING)).toBeUndefined();
    expect(extractUserIdentityName(null, BINDING)).toBeUndefined();
    expect(extractUserIdentityName({ other: { first_name: 'Ada' } }, BINDING)).toBeUndefined();
    expect(extractUserIdentityName({ context: 'Ada' }, BINDING)).toBeUndefined();
    expect(extractUserIdentityName({ context: [{ first_name: 'Ada' }] }, BINDING)).toBeUndefined();
  });
});
