import type { CaptureLockTarget } from './consultation-capture-lock.interface';

/** One key per consultation, tenant id in the key (rule 09). Never scanned: always addressed by id. */
export function captureLockRedisKey(target: CaptureLockTarget): string {
  return `consultation:capture:${target.tenantId}:${target.consultationId}`;
}
