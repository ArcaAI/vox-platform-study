import type { TestProviderConnectionResponse } from '../dto';
import type { AiProviderHealthStatus, ProviderHealthDetail } from './provider-health.constants';

/** What one probe says about reachability, before the attempt error rate is looked at. */
export type ProbeVerdictStatus = Extract<AiProviderHealthStatus, 'HEALTHY' | 'UNREACHABLE' | 'NOT_TESTED'>;

export interface ProbeVerdict {
  status: ProbeVerdictStatus;
  detail: ProviderHealthDetail;
}

/** The per-probe time limit expired. The probe itself keeps running, but its answer is no longer waited for. */
export class ProbeTimeoutError extends Error {
  constructor(readonly timeoutMs: number) {
    super(`the health probe did not answer within ${timeoutMs} ms`);
    this.name = 'ProbeTimeout';
  }
}

const verdict = (status: ProbeVerdictStatus, errorClass: string | null, httpStatus: number | null = null): ProbeVerdict => ({
  status,
  detail: { errorClass, httpStatus },
});

type ProbeOutcome = Pick<TestProviderConnectionResponse, 'ok' | 'message' | 'probe'>;

/**
 * Read a probe answer. `ProviderConnectionProbe` returns `{ ok, message, probe }` and its message
 * is the only place it says why, so the class is derived from the shapes it produces. The message
 * itself is never kept (it can carry a host or an address).
 */
export function classifyProbeOutcome(outcome: ProbeOutcome): ProbeVerdict {
  if (outcome.ok) return verdict('HEALTHY', null);

  const message = outcome.message;
  if (/^No .+ to test/i.test(message)) return verdict('NOT_TESTED', 'NoCredential');
  if (/^Rejected/i.test(message)) return verdict('UNREACHABLE', 'AuthRejected');

  const responded = /responded (\d{3})/i.exec(message);
  if (responded) return verdict('UNREACHABLE', 'HttpServerError', Number(responded[1]));

  if (/redirect/i.test(message)) return verdict('UNREACHABLE', 'Redirect');
  if (/timed out|timeout|aborted/i.test(message)) return verdict('UNREACHABLE', 'Timeout');
  if (/could not reach/i.test(message)) return verdict('UNREACHABLE', 'ConnectionFailed');
  return verdict('UNREACHABLE', 'ProbeFailed');
}

/**
 * Read a probe that threw. The probe throws a named 400 for a target the guard refuses, so that is
 * UNREACHABLE with the exception's class name; a 404 means it cannot address the row at all
 * (a platform-only combination), which says nothing about the endpoint, so NOT_TESTED.
 */
export function classifyProbeError(error: unknown): ProbeVerdict {
  if (error instanceof ProbeTimeoutError) return verdict('UNREACHABLE', 'Timeout');
  const name = error instanceof Error ? error.constructor.name : '';
  if (name === 'NotFoundException') return verdict('NOT_TESTED', 'NotFoundException');
  return verdict('UNREACHABLE', name && name !== 'Error' ? name : 'ProbeFailed');
}

export interface AttemptStats {
  attempts: number;
  failures: number;
}

export interface DegradedPolicy {
  degradedErrorRate: number;
  degradedMinAttempts: number;
}

/**
 * DEGRADED means reachable AND failing more than the threshold. An unreachable or untested
 * connection keeps what the probe said, and a sample below the floor is not evidence.
 */
export function resolveHealthStatus(
  probeStatus: ProbeVerdictStatus,
  stats: AttemptStats | undefined,
  policy: DegradedPolicy,
): AiProviderHealthStatus {
  if (probeStatus !== 'HEALTHY' || !stats || stats.attempts < policy.degradedMinAttempts || stats.attempts === 0) return probeStatus;
  return stats.failures / stats.attempts > policy.degradedErrorRate ? 'DEGRADED' : 'HEALTHY';
}
