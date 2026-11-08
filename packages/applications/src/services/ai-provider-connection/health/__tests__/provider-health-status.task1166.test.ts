/**
 * TASK-1166 AC-D7 — how one probe result and the recent attempt error rate become a persisted
 * health status. Pure functions: no Nest, no database, no network.
 */
import { describe, expect, it } from 'vitest';
import { AI_PROVIDER_HEALTH_STATUSES } from '../provider-health.constants';
import { classifyProbeError, classifyProbeOutcome, resolveHealthStatus, ProbeTimeoutError } from '../provider-health-status';

const policy = { degradedErrorRate: 0.2, degradedMinAttempts: 5 };

describe('AI_PROVIDER_HEALTH_STATUSES', () => {
  it('is the vocabulary the W0 column and AC-D7 name, in one place', () => {
    expect([...AI_PROVIDER_HEALTH_STATUSES]).toEqual(['HEALTHY', 'DEGRADED', 'UNREACHABLE', 'NOT_TESTED']);
  });
});

describe('classifyProbeOutcome — what the existing probe says', () => {
  it('a passing probe is HEALTHY with an empty detail', () => {
    expect(classifyProbeOutcome({ ok: true, message: 'Connected — key accepted', probe: 'auth' })).toEqual({
      status: 'HEALTHY',
      detail: { errorClass: null, httpStatus: null },
    });
  });

  it('a 5xx answer is UNREACHABLE and keeps the status code, not the message', () => {
    const verdict = classifyProbeOutcome({ ok: false, message: 'Endpoint responded 503', probe: 'reachability' });
    expect(verdict).toEqual({ status: 'UNREACHABLE', detail: { errorClass: 'HttpServerError', httpStatus: 503 } });
  });

  it('a rejected key is UNREACHABLE (the provider is not serving this connection)', () => {
    expect(classifyProbeOutcome({ ok: false, message: 'Rejected — invalid key', probe: 'auth' })).toEqual({
      status: 'UNREACHABLE',
      detail: { errorClass: 'AuthRejected', httpStatus: null },
    });
  });

  it('a connection with no key to present is NOT_TESTED, not UNREACHABLE', () => {
    const verdict = classifyProbeOutcome({
      ok: false,
      message: 'No key to test — supply `apiKey` or store one on the connection first',
      probe: 'auth',
    });
    expect(verdict.status).toBe('NOT_TESTED');
    expect(verdict.detail.errorClass).toBe('NoCredential');
  });

  it.each([
    ['Could not reach endpoint: connect ECONNREFUSED 10.0.0.5:11434', 'ConnectionFailed'],
    ['Could not reach endpoint: The operation was aborted due to timeout', 'Timeout'],
    ['Could not reach endpoint: the endpoint answered with a redirect (302), which is not followed', 'Redirect'],
  ])('%s → UNREACHABLE / %s', (message, errorClass) => {
    expect(classifyProbeOutcome({ ok: false, message, probe: 'reachability' })).toEqual({
      status: 'UNREACHABLE',
      detail: { errorClass, httpStatus: null },
    });
  });

  it('never copies the probe message into the detail (it can carry a host or an address)', () => {
    const verdict = classifyProbeOutcome({ ok: false, message: 'Could not reach endpoint: connect ECONNREFUSED 10.9.9.9:1', probe: 'reachability' });
    expect(JSON.stringify(verdict.detail)).not.toContain('10.9.9.9');
    expect(Object.keys(verdict.detail).sort()).toEqual(['errorClass', 'httpStatus']);
  });
});

describe('classifyProbeError — the probe threw instead of answering', () => {
  it('a refused target (egress guard, malformed URL) is UNREACHABLE with the exception class', () => {
    class BadRequestException extends Error {}
    const verdict = classifyProbeError(new BadRequestException('baseUrl is not permitted. 10.0.0.5 …'));
    expect(verdict).toEqual({ status: 'UNREACHABLE', detail: { errorClass: 'BadRequestException', httpStatus: null } });
  });

  it('a row the probe cannot address at all is NOT_TESTED', () => {
    class NotFoundException extends Error {}
    expect(classifyProbeError(new NotFoundException('No connection row')).status).toBe('NOT_TESTED');
  });

  it('the per-probe timeout is UNREACHABLE / Timeout', () => {
    expect(classifyProbeError(new ProbeTimeoutError(8000))).toEqual({
      status: 'UNREACHABLE',
      detail: { errorClass: 'Timeout', httpStatus: null },
    });
  });

  it('a non-Error throw degrades to a generic class instead of crashing the sweep', () => {
    expect(classifyProbeError('boom').detail.errorClass).toBe('ProbeFailed');
  });
});

describe('resolveHealthStatus — DEGRADED is reachable AND failing more than the threshold', () => {
  it('stays HEALTHY below the threshold', () => {
    expect(resolveHealthStatus('HEALTHY', { attempts: 100, failures: 19 }, policy)).toBe('HEALTHY');
  });

  it('is DEGRADED above the threshold', () => {
    expect(resolveHealthStatus('HEALTHY', { attempts: 100, failures: 21 }, policy)).toBe('DEGRADED');
  });

  it('exactly at the threshold is not above it', () => {
    expect(resolveHealthStatus('HEALTHY', { attempts: 100, failures: 20 }, policy)).toBe('HEALTHY');
  });

  it('too few attempts is no evidence: one failure of one attempt is not DEGRADED', () => {
    expect(resolveHealthStatus('HEALTHY', { attempts: 1, failures: 1 }, policy)).toBe('HEALTHY');
    expect(resolveHealthStatus('HEALTHY', { attempts: 4, failures: 4 }, policy)).toBe('HEALTHY');
    expect(resolveHealthStatus('HEALTHY', { attempts: 5, failures: 5 }, policy)).toBe('DEGRADED');
  });

  it('no attempts in the window leaves a reachable provider HEALTHY', () => {
    expect(resolveHealthStatus('HEALTHY', undefined, policy)).toBe('HEALTHY');
  });

  it('an unreachable or untested provider is never upgraded or relabelled by its error rate', () => {
    expect(resolveHealthStatus('UNREACHABLE', { attempts: 100, failures: 0 }, policy)).toBe('UNREACHABLE');
    expect(resolveHealthStatus('NOT_TESTED', { attempts: 100, failures: 100 }, policy)).toBe('NOT_TESTED');
  });
});
