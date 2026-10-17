/**
 * TASK-1071 — `HopeAPIError.message` / `problems` pass through the redactor. An error message ends
 * up in host logs and error trackers; a gateway validation message can echo a submitted value.
 */

import { describe, expect, it } from 'vitest';

import { BadRequestError, HopeAPIError, NotFoundError, fromResponse } from '../errors';
import { redactText } from '../redact';

describe('redactText', () => {
  it.each([
    ['contact jane.doe@example.org now', 'contact [REDACTED] now'],
    ['phone +1 (555) 010-9999 on file', 'phone [REDACTED] on file'],
    ['MRN 00412345 is invalid', 'MRN [REDACTED] is invalid'],
    ['dob 1984-03-07 rejected', 'dob [REDACTED] rejected'],
    ['dob 07/03/1984 rejected', 'dob [REDACTED] rejected'],
    ['Consultation 0192f0c4-1111-7aaa-8bbb-123456789abc not found', 'Consultation [REDACTED] not found'],
  ])('%s', (input, expected) => {
    expect(redactText(input)).toBe(expected);
  });

  it('leaves ordinary operator text alone', () => {
    const text = 'Request failed with status 409. property foo should not exist; limit must not be greater than 100';
    expect(redactText(text)).toBe(text);
  });
});

describe('HopeAPIError redaction', () => {
  it('redacts message and every problem on construction', () => {
    const err = new HopeAPIError({
      status: 400,
      message: 'patient email jane@example.org is taken',
      problems: ['phone 5550109999 is invalid', 'name must be a string'],
    });
    expect(err.message).toBe('patient email [REDACTED] is taken');
    expect(err.problems).toEqual(['phone [REDACTED] is invalid', 'name must be a string']);
  });

  it('redacts through fromResponse and the subclasses that decorate the message', () => {
    const res = new Response(JSON.stringify({ message: 'externalRef MRN-00412345 unknown', problems: ['dob 1984-03-07 in the future'] }), {
      status: 404,
      headers: { 'content-type': 'application/json' },
    });
    const err = fromResponse(res, { message: 'externalRef MRN-00412345 unknown', problems: ['dob 1984-03-07 in the future'] });
    expect(err).toBeInstanceOf(NotFoundError);
    expect(err.message).not.toContain('00412345');
    expect(err.message).toContain('404-over-403');
    expect(err.problems).toEqual(['dob [REDACTED] in the future']);
  });

  it('does not touch the request id or code', () => {
    const err = new BadRequestError({ code: 'VALIDATION.FAILED', requestId: '0192f0c4-1111-7aaa-8bbb-123456789abc' });
    expect(err.requestId).toBe('0192f0c4-1111-7aaa-8bbb-123456789abc');
    expect(err.code).toBe('VALIDATION.FAILED');
  });
});
