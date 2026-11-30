// TASK-1184 W4 (AC-5) — live-transcription capacity, the gateway's half.
//
// Admission itself is FLEET-WIDE in Redis and runs in `apps/stt` on session create
// (`apps/stt/src/stt/streaming/admission.py`, `fleet_admission.py`). The gateway does not count
// sessions a second time; it does two things:
//
//  1. resolves the tenant's share (`stt.capacity.perTenantMaxStreams`, tenant → SYSTEM) and pushes
//     it on the create body as `tenant_max_streams` — `apps/stt` holds no database and no tenant
//     settings, so a tenant-varying value reaches it per request (rule 06, D-1);
//  2. turns STT's typed 429 into its own typed 429 (`SttCapacityExceededException`), which the WS
//     path maps to close 1013 + JSON reason + retry hint (OD-16).
//
// ## The error contract (consumed by the WS lane, L-W23)
//
// STT 429 `detail`, and the gateway's 429 body, both carry:
//
//   code               'STT_CAPACITY_EXCEEDED' — match on this, never on `message`
//   scope              'fleet' | 'tenant' | 'worker' — what is full; or 'store_memory' (W8 F9,
//                      OD-W7-47): the gateway's own refusal of a NEW session while the realtime
//                      store is near `maxmemory` (`stt-store-memory-admission.ts`)
//   used, limit        the numbers of that scope (sessions; for 'store_memory', PERCENT of maxmemory)
//   retryAfterSeconds  integer seconds; also the `Retry-After` header on the HTTP 429
//
// A WS refusal sends close 1013 with a JSON reason `{ code, scope, retryAfterSeconds }`
// (`sttCapacityRetryAfterSeconds` reads the seconds off the exception).

import { HttpException, HttpStatus } from '@nestjs/common';
import { STT_CAPACITY_PER_TENANT_MAX_STREAMS_KEY, STT_RUNTIME_PULL_SETTINGS } from '../../settings-registry/descriptors/stt-runtime.descriptors';
import type { TenantSettingsService } from '../../settings-registry/tenant-settings.service';

export { STT_CAPACITY_MAX_STREAMS_KEY, STT_CAPACITY_PER_TENANT_MAX_STREAMS_KEY } from '../../settings-registry/descriptors/stt-runtime.descriptors';

/** The stable code on STT's 429 detail and on the gateway's 429 body. */
export const STT_CAPACITY_EXCEEDED_CODE = 'STT_CAPACITY_EXCEEDED';

export type SttCapacityScope = 'fleet' | 'tenant' | 'worker' | 'store_memory';

/** The 429 `detail` `apps/stt` answers a session create with over capacity. */
export interface SttCapacityExceededDetail {
  code: typeof STT_CAPACITY_EXCEEDED_CODE;
  scope: SttCapacityScope;
  used: number;
  limit: number;
  retryAfterSeconds: number;
  message?: string;
}

/**
 * The Retry-After used when STT sent no usable one: the STT worker heartbeat interval's declared
 * default, the cadence at which fleet leases are renewed and reclaimed — the earliest a retry can
 * see a different answer. Read off the descriptor so the two cannot drift.
 */
const FALLBACK_RETRY_AFTER_SECONDS = Number(STT_RUNTIME_PULL_SETTINGS.find((d) => d.key === 'stt.streaming.workerHeartbeatS')?.default) || 1;

/** Whether an STT error `detail` is the typed over-capacity answer. */
export function isSttCapacityExceeded(detail: unknown): detail is SttCapacityExceededDetail {
  return typeof detail === 'object' && detail !== null && (detail as { code?: unknown }).code === STT_CAPACITY_EXCEEDED_CODE;
}

function positiveInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.ceil(value) : null;
}

/** Live transcription is at capacity. HTTP 429; the WS path closes 1013 with the same fields. */
export class SttCapacityExceededException extends HttpException {
  readonly scope: SttCapacityScope;
  readonly retryAfterSeconds: number;

  constructor(input: { scope: SttCapacityScope; used: number; limit: number; retryAfterSeconds: number }) {
    super(
      {
        statusCode: HttpStatus.TOO_MANY_REQUESTS,
        code: STT_CAPACITY_EXCEEDED_CODE,
        scope: input.scope,
        used: input.used,
        limit: input.limit,
        retryAfterSeconds: input.retryAfterSeconds,
        message:
          input.scope === 'tenant'
            ? 'Your organisation is using all of its live transcription sessions. Please retry shortly, or end a live session.'
            : 'Live transcription is at capacity. Please retry shortly.',
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
    this.scope = input.scope;
    this.retryAfterSeconds = input.retryAfterSeconds;
  }

  static fromSttDetail(detail: SttCapacityExceededDetail | Record<string, unknown>): SttCapacityExceededException {
    const d = detail as Partial<SttCapacityExceededDetail>;
    const scope: SttCapacityScope = d.scope === 'tenant' || d.scope === 'worker' ? d.scope : 'fleet';
    return new SttCapacityExceededException({
      scope,
      used: typeof d.used === 'number' ? d.used : 0,
      limit: typeof d.limit === 'number' ? d.limit : 0,
      retryAfterSeconds: positiveInt(d.retryAfterSeconds) ?? FALLBACK_RETRY_AFTER_SECONDS,
    });
  }
}

/** The retry hint of an over-capacity refusal, or `null` for any other error. */
export function sttCapacityRetryAfterSeconds(error: unknown): number | null {
  return error instanceof SttCapacityExceededException ? error.retryAfterSeconds : null;
}

/**
 * The tenant's share of the STT fleet: tenant row → SYSTEM row → descriptor default (0).
 * `null` = no per-tenant cap. Never throws — `open-to-default`: a value that cannot be read or is
 * not a whole number ≥ 0 admits under the fleet limit rather than refusing every session.
 */
export function resolveSttTenantMaxStreams(settings: Pick<TenantSettingsService, 'resolve'>, tenantId: string): number | null {
  try {
    const { value } = settings.resolve<unknown>(STT_CAPACITY_PER_TENANT_MAX_STREAMS_KEY, tenantId);
    return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}
