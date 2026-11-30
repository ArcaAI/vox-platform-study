import { HttpService } from '@nestjs/axios';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { AxiosRequestConfig, AxiosResponse } from 'axios';
import { Counter, register } from 'prom-client';
import { firstValueFrom, type Observable } from 'rxjs';
import { PLATFORM_DEFAULTS_OFF } from '@arcaai/exceptions';
import { AiCapability, AiCostBasis, AiDeploymentKind, AiUsageUnit } from '@arcaai/domains';
import { IAppSettingsService } from '../../baseServices/_meta/appSettings';
import { IConfigService } from '../../baseServices/_meta/config';
import { SecretsService } from '../../baseServices/_meta/secrets';
import { IEntitlementsService } from '../../entitlements/IEntitlementsService';
import { IProviderCapacityService } from '../../provider-capacity/IProviderCapacityService';
import { PLATFORM_DEFAULTS_OFF_REASON, PlatformDefaultsOffException } from '../../agent/platform-defaults-off.exception';
import { asrProviderFromSpec } from '../asr-provider';
// TASK-999 (D-5(a)/D-6(a)) — realtime sessions become `TranscriptionJob` rows, and
// the row is what carries `resolvedSpec` at teardown.
import { resolveServedBy } from '../served-by';
import { TranscriptionJobService } from '../job/transcriptionJob.service';
import type { CompletedStreamSessionJob } from '../job/ITranscriptionJobService';
import { appendComputeAndByteUnits, IUsageLedgerService, UsageIdempotencyKey, type UsageTrigger } from '../../usageLedger';
import { IVoiceProfileService, RuntimeVoiceProfile } from '../../user/voiceProfile/IVoiceProfileService';
import { TENANTLESS, TenantlessReason, internalServiceHeaders, resolveInternalAccessToken } from '../../../common';
import { languageResolutionFromWire, type LanguageResolution } from '../../../common/language';
import { STT_GATEWAY_DEFAULTS, STT_SESSION_CREATE_TIMEOUT_MS_KEY } from '../../settings-registry/descriptors/stt-gateway.descriptors';
import {
  STT_STREAMING_TEARDOWN_TIMEOUT_MS_DEFAULT,
  STT_STREAMING_TEARDOWN_TIMEOUT_MS_KEY,
} from '../../settings-registry/descriptors/stt-streaming-teardown.descriptors';
import { IStreamingSessionService } from './IStreamingSessionService';
import { isSttCapacityExceeded, SttCapacityExceededException } from './stt-capacity';
import { SttStoreMemoryAdmission } from './stt-store-memory-admission';
import {
  STT_OWNER_ROUTED_HEADER,
  STT_SESSION_OWNED_CODE,
  SttEpochStaleException,
  SttOwnerRouter,
  SttSessionOwnedException,
  type SttWorkerTarget,
} from './stt-owner-router';
import {
  isSttStreamingDraining,
  isSttStreamingUnavailable,
  SttStreamingDrainingException,
  SttStreamingUnavailableException,
} from './stt-streaming-unavailable';
// TASK-985 D8 §1.5 item 4 / §8 N-5 — a teardown that emits no ledger row must be COUNTED, not
// merely absent. Before this, the M-23 ledger loss required a code read to find.
import { sttStreamTeardownSummaryMissingTotal } from './stt-gateway.metrics';

import {
  CreateStreamingSessionRequest,
  SttLanguageModeCatalog,
  StreamingAvailability,
  StreamingSessionStatus,
  StreamingSessionTeardownSummary,
  StreamingUsageSegment,
} from './dto';

/**
 * TASK-1184 W12 (F-E14-8) — job rows a gateway removal RETRY closed without a usage summary.
 *
 * Each one is a session that was served but not billed: its summary went to an earlier attempt the
 * gateway had already abandoned. `outcome`: `closed` (this retry closed a still-open row),
 * `already_closed` (another path got there first), `no_row`, `error` (the row write failed).
 */
export const STT_STREAM_JOB_CLOSED_WITHOUT_SUMMARY_TOTAL = 'stt_stream_job_closed_without_summary_total';
export const sttStreamJobClosedWithoutSummaryTotal: Counter<'outcome'> =
  (register.getSingleMetric(STT_STREAM_JOB_CLOSED_WITHOUT_SUMMARY_TOTAL) as Counter<'outcome'> | undefined) ??
  new Counter({
    name: STT_STREAM_JOB_CLOSED_WITHOUT_SUMMARY_TOTAL,
    help: 'Streaming job rows closed by a gateway removal retry that got no usage summary (served, not billed). Labelled by outcome.',
    labelNames: ['outcome'] as const,
    registers: [register],
  });

/** TASK-1184 W12 (F-E14-8) — how a `removeSession` call came about. */
export interface RemoveSessionOptions {
  /**
   * `true` only from `SessionRemovalRetryService`: an earlier DELETE for this session already failed
   * (typically timed out while STT was still tearing down), so a summary STT built may have gone to
   * that abandoned request. A retry that then ends with no summary closes the row instead of leaving
   * it to the reaper. Absent on a first attempt, whose 204 is the TASK-1092 X7 loser of two
   * concurrent DELETEs and must leave the row to the request that holds the summary.
   */
  retryAfterFailure?: boolean;
}

/**
 * Declared reason for the session-scoped hops that legitimately hold no tenant.
 *
 * Session teardown is reached from three background paths that carry only a
 * session id — the SIGTERM/rolling-deploy sweep in `SttWsGateway`, the Redis
 * `stt:session-removal:retry` set drained by `SessionRemovalRetryService`, and
 * the compat gateway's disconnect handler. Their envelopes have no tenant
 * column, which is exactly `TENANTLESS.JOB_QUEUE`. Every caller that DOES hold
 * a tenant threads it explicitly — declaring tenant-less-ness with a tenant one
 * line above is the failure this contract exists to prevent.
 */
const SESSION_TENANTLESS_REASON = TENANTLESS.JOB_QUEUE;

/**
 * TASK-1184 W8 — direct create attempts before the Service decides. Two picks, plus one more after
 * a draining answer: enough to step around one full and one draining worker without turning a
 * fleet that is genuinely full into a fan-out of refusals.
 */
const MAX_PLACEMENT_ATTEMPTS = 3;

/**
 * TASK-1184 W8 (decision d) — transport errors that mean the request never reached the worker
 * (a pod IP gone, a NetworkPolicy drop), so the Service may serve it instead. An axios TIMEOUT
 * (`ECONNABORTED`) and a reset (`ECONNRESET`) are deliberately absent: the worker may have acted on that request.
 */
const NOT_REACHED_CODES = new Set(['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ETIMEDOUT', 'EAI_AGAIN', 'ENOTFOUND']);

/** A call sent to `baseUrl`; `routed` is `{}` for the Service, or the owner-routed header + agent. */
type SttSend<T> = (baseUrl: string, routed: AxiosRequestConfig) => Observable<AxiosResponse<T>>;

/* eslint-disable @typescript-eslint/no-explicit-any -- axios errors are untyped here, as in the catch blocks below */
const statusOf = (error: any): number | undefined => error?.response?.status;
const neverReached = (error: any): boolean => statusOf(error) === undefined && NOT_REACHED_CODES.has(error?.code);
/* eslint-enable @typescript-eslint/no-explicit-any -- only the two helpers above */

/** The `{code: STT_SESSION_OWNED, ownerWorkerId}` body of a 409, at the top level or under `detail`, else `null`. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the axios error shape, as statusOf above
function sessionOwnedBodyOf(error: any): { ownerWorkerId: string | null } | null {
  if (statusOf(error) !== 409) return null;
  const data = error?.response?.data;
  const body = data?.code === STT_SESSION_OWNED_CODE ? data : data?.detail?.code === STT_SESSION_OWNED_CODE ? data.detail : null;
  return body ? { ownerWorkerId: typeof body.ownerWorkerId === 'string' ? body.ownerWorkerId : null } : null;
}

/** Merge the routed half (header + agent) into a call's own config. */
function withRouting(config: AxiosRequestConfig & { headers: Record<string, string> }, routed: AxiosRequestConfig): AxiosRequestConfig {
  return { ...config, ...routed, headers: { ...config.headers, ...(routed.headers as Record<string, string> | undefined) } };
}

/** TASK-1004 — `{ languageResolution }` from an STT session payload, or `{}` when absent/malformed. */
function languageResolutionOf(data: unknown): { languageResolution?: LanguageResolution } {
  const raw = (data as { language_resolution?: unknown; languageResolution?: unknown } | null) ?? {};
  const receipt = languageResolutionFromWire(raw.language_resolution ?? raw.languageResolution);
  return receipt ? { languageResolution: receipt } : {};
}

/**
 * StreamingSessionService
 *
 * Manages streaming session lifecycle by communicating with the STT
 * internal API endpoints:
 * - GET /internal/streaming/availability
 * - POST /internal/streaming/sessions
 * - GET /internal/streaming/sessions/{sessionId}
 * - DELETE /internal/streaming/sessions/{sessionId}
 *
 * This is a brand-new service for STT WebSocket streaming.
 * It does NOT touch or reuse the old STT v1 WebSocket implementation.
 *
 * This is also the ONE emission point for the
 * `transcribe.stream` usage-ledger row. Every caller (the DELETE controller
 * route, the WS gateway's disconnect/finalize/shutdown paths, the removal
 * retry service, and the stt-compat surface) tears a session down through
 * `removeSession`, so putting emission here — rather than duplicating it per
 * caller — guarantees they all flow through the same path.
 */
/**
 * TASK-1100 (OD-5) — the capture-group membership a session was created with. NEVER sent to
 * `apps/stt`: it only decides what the session's own usage row is stamped with at teardown.
 */
interface CaptureDeclaration {
  captureGroupId?: string;
  micId?: string;
}

@Injectable()
export class StreamingSessionService implements IStreamingSessionService {
  private readonly logger = new Logger(StreamingSessionService.name);
  private readonly sttBaseUrl: string;

  constructor(
    private readonly httpService: HttpService,
    @Optional() @Inject(IConfigService) private readonly configService?: IConfigService,
    // Optional + trailing so every existing 2-arg construction (tests,
    // and any DI graph that doesn't wire the ledger) keeps compiling —
    // emission is simply skipped when this is absent.
    @Optional() @Inject(IUsageLedgerService) private readonly usageLedgerService?: IUsageLedgerService,
    // Optional + trailing so every existing positional construction keeps
    // compiling. `apps/stt` now runs `ServiceAuthMiddleware`, so an unwired
    // secrets service means an EMPTY token — sent anyway, and rejected by stt,
    // rather than the hop silently downgrading to unauthenticated HTTP.
    @Optional() @Inject(SecretsService) private readonly secretsService?: SecretsService,
    // TASK-887 — resolves the session user's ENROLLED voice profiles for the agent's
    // embedding model. Optional and trailing like the three above: without it a session
    // still opens and diarizes, with generic `Speaker N` labels.
    @Optional() @Inject(IVoiceProfileService) private readonly voiceProfileService?: IVoiceProfileService,
    // TASK-890 (§3.13) — `monthlySttSessionSeconds` was recorded at teardown and
    // checked NOWHERE, so a tenant past its live-transcription allowance kept
    // opening sessions and met the overrun on its invoice. Optional + trailing
    // like the four above; absent ⇒ ungated, exactly as before.
    @Optional() @Inject(IEntitlementsService) private readonly entitlements?: IEntitlementsService,
    // TASK-944 — the governed session-create budget (see `sessionCreateTimeoutMs`).
    // Optional + trailing like the five above; absent ⇒ the descriptor's own default,
    // which is what an unwritten `GlobalSetting` row resolves to anyway.
    @Optional() @Inject(IAppSettingsService) private readonly appSettingsService?: IAppSettingsService,
    // TASK-998 OD-4 — the OUTBOUND vendor-capacity guard. A live consultation is
    // now ONE persistent socket rather than N requests, so the dimension that
    // binds here is the vendor's CONCURRENT-stream cap (Sarvam 20/100/100 by
    // account tier), not its per-minute request cap. Optional + trailing like the
    // six above; absent ⇒ unbounded, exactly as before.
    @Optional() @Inject(IProviderCapacityService) private readonly providerCapacity?: IProviderCapacityService,
    // TASK-999 (D-5(a)) — a realtime session is now a `TranscriptionJob` row
    // (`jobType = STREAMING`), written at open and closed at teardown, so the
    // admin job list can show both kinds and a session survives the 24 h Redis
    // TTL that used to be its only trace. Optional + trailing like the seven
    // above; absent ⇒ no row is written, exactly as before. EVERY call through
    // it is wrapped: a bookkeeping row must never be able to fail a
    // consultation (see `recordStreamJobOpen` / `closeStreamJob`).
    @Optional() @Inject(TranscriptionJobService) private readonly transcriptionJobService?: TranscriptionJobService,
    // TASK-1184 W8 — owner routing and P2C placement from what apps/stt publishes in Redis.
    // Optional + trailing like the eight above; absent (or no Redis) ⇒ every call goes through the
    // STT Service, exactly as before.
    @Optional() private readonly ownerRouter?: SttOwnerRouter,
    // TASK-1184 W8 F9 (OD-W7-47) — refuses NEW sessions while the realtime store is near its
    // maxmemory (cached INFO sample). Optional + trailing like the nine above; absent ⇒ no guard.
    @Optional() private readonly storeMemory?: SttStoreMemoryAdmission,
  ) {
    this.sttBaseUrl = this.configService?.config?.STT_URL || 'http://localhost:8861';
    this.logger.log({
      message: 'StreamingSessionService initialized',
      sttBaseUrl: this.sttBaseUrl,
    });
  }

  /**
   * Build the `X-Service-Token` + `X-Tenant-Id` pair for one hop to stt.
   *
   * D-D: the ONE shared `INTERNAL_ACCESS_TOKEN` (there has never been an
   * `STT_SERVICE_TOKEN` — `platform-secrets.descriptors.ts` says so explicitly —
   * so the legacy key is passed only to satisfy the shared resolver's signature
   * and never resolves to anything).
   */
  /**
   * TASK-887 — the session user's ENROLLED voice profiles, filtered to the agent's
   * speaker-embedding model.
   *
   * Nothing is resolved unless the session will actually use them: diarization on, an
   * embedding model bound, and a user to attribute. A profile from another model is not
   * fetched at all — the model is a WHERE clause, not a post-filter — because comparing
   * vectors across embedding spaces is meaningless rather than merely inaccurate.
   */
  /**
   * The gateway's budget for `POST /internal/streaming/sessions`, resolved PER CALL.
   *
   * TASK-944: this was the literal `timeout: 15000`. Measured on `hope-v2-dev`
   * 2026-09-10, the first session after an STT pod restart took 16 870 ms and STT
   * answered **201** — 1 870 ms after the gateway had aborted and 503'd the clinician.
   * A warm session is 0.1–0.5 s, so the literal failed on exactly one request per
   * deploy, which is why no test ever caught it.
   *
   * Resolved on every call rather than captured on `this`, so an operator's write
   * governs the NEXT session open with no redeploy — a cold-start budget moves whenever
   * the model set or the GPU contention profile does, which is precisely what
   * disqualifies it from being a compile-time constant.
   */
  private sessionCreateTimeoutMs(): number {
    const fallback = STT_GATEWAY_DEFAULTS[STT_SESSION_CREATE_TIMEOUT_MS_KEY];
    return this.appSettingsService?.getValueWithDefault<number>(STT_SESSION_CREATE_TIMEOUT_MS_KEY, fallback) ?? fallback;
  }

  /**
   * TASK-1184 W12 (F-E14-8) — the gateway's budget for `DELETE /internal/streaming/sessions/:id`,
   * resolved PER CALL like {@link sessionCreateTimeoutMs}. It was the literal `30000`, below the ~61 s
   * teardown E-14 r3 measured, so STT's summary went to a request the gateway had already abandoned.
   */
  private sessionTeardownTimeoutMs(): number {
    const fallback = STT_STREAMING_TEARDOWN_TIMEOUT_MS_DEFAULT;
    return this.appSettingsService?.getValueWithDefault<number>(STT_STREAMING_TEARDOWN_TIMEOUT_MS_KEY, fallback) ?? fallback;
  }

  /**
   * TASK-999 (D-5(a)) — write the `TranscriptionJob` row that mirrors this session.
   *
   * SWALLOWS EVERYTHING. Session creation is the clinical path: the clinician is
   * waiting, the socket is about to carry audio, and this row is bookkeeping for
   * an admin screen. A DB hiccup, an unwired service or a CLS-less caller must
   * cost a log line and nothing else — never a failed consultation. The
   * consequence is explicit and accepted: a session whose row was not written is
   * simply absent from the job list, which is what happened to EVERY realtime
   * session before this ticket.
   *
   * Called after the STT `POST` has succeeded, so a session that never opened
   * (503 at capacity, transport error) leaves no row behind.
   */
  private async recordStreamJobOpen(dto: CreateStreamingSessionRequest): Promise<void> {
    if (!this.transcriptionJobService) return;
    const capture = dto as CreateStreamingSessionRequest & CaptureDeclaration;
    try {
      await this.transcriptionJobService.createForStreamSession({
        tenantId: dto.tenantId,
        streamSessionId: dto.sessionId,
        consultationId: dto.consultationId,
        // The agent VERSION the session opened on, read off the spec the gateway
        // already resolved — the same value a BATCH row carries, so both kinds of
        // row answer "which agent ran this" the same way.
        agentVersionId: dto.resolvedSpec?.agent?.versionId ?? null,
        resolvedSpec: dto.resolvedSpec ?? null,
        userId: dto.userId ?? null,
        // TASK-1100 — carried for the job row; the row is where a teardown on another process reads it.
        ...(capture.captureGroupId ? { captureGroupId: capture.captureGroupId, micId: capture.micId } : {}),
      });
    } catch (error) {
      this.logger.warn({
        message: 'stt.stream.job_row_open_failed — the session is live but has no TranscriptionJob row; it will be absent from the job list',
        sessionId: dto.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * TASK-999 — close that row at teardown and hand back what it recorded.
   *
   * Swallows for the same reason {@link recordStreamJobOpen} does, and for one
   * more: three of the four teardown callers treat a throw as retryable, so a
   * failure here would re-run a teardown that had already succeeded.
   *
   * The return value is not just bookkeeping — the row is the ONLY place the
   * gateway can still read this session's `resolvedSpec` at teardown, and that is
   * what lets {@link emitStreamingUsage} stamp a real ASR model onto the usage
   * rows instead of the `null` it used to write.
   */
  private async closeStreamJob(summary: StreamingSessionTeardownSummary): Promise<CompletedStreamSessionJob | null> {
    if (!this.transcriptionJobService) return null;
    try {
      // The engine the session ENDED on: segments arrive in first-appearance
      // order, so the last billable one is the engine that was serving when the
      // session closed. Falls back to the summary's own scalar, which apps/stt
      // documents as the last-loaded engine — the same fact by another route.
      const segments = StreamingSessionService.usageSegments(summary);
      const engine = segments.length > 0 ? segments[segments.length - 1].engine : summary.engine;

      return await this.transcriptionJobService.completeStreamSessionJob(summary.session_id, { engine });
    } catch (error) {
      this.logger.warn({
        message: 'stt.stream.job_row_close_failed — the session was torn down but its TranscriptionJob row was not closed',
        sessionId: summary.session_id,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /**
   * TASK-1184 W12 (F-E14-8) — close the row of a session a gateway RETRY tore down without a summary.
   *
   * COMPLETED, not FAILED: the session was served and ended (STT answered the retry 204 because an
   * earlier, abandoned attempt claimed its summary), and FAILED/`STT_SESSION_GONE` on a served session
   * is the defect TASK-1092 X7 removed. `completeStreamSessionJob` only writes a row that is still
   * open, so a row another path closed keeps its state. The engine is unknown (`null`): servedBy
   * falls back to the row's own resolved spec. Best-effort like {@link closeStreamJob}.
   */
  private async closeStreamJobWithoutSummary(sessionId: string): Promise<void> {
    if (!this.transcriptionJobService) return;
    let outcome: 'closed' | 'already_closed' | 'no_row' | 'error';
    try {
      const closed = await this.transcriptionJobService.completeStreamSessionJob(sessionId, { engine: null });
      outcome = !closed ? 'no_row' : closed.alreadyCompleted ? 'already_closed' : 'closed';
    } catch (error) {
      outcome = 'error';
      this.logger.warn({
        message: 'stt.stream.job_row_close_failed — a retried teardown ended without a summary and its TranscriptionJob row was not closed',
        sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    sttStreamJobClosedWithoutSummaryTotal.inc({ outcome });
    this.logger.warn({
      message:
        'stt.stream.job_row_closed_without_summary — a retried teardown got no usage summary (an earlier attempt that ' +
        'the gateway abandoned received it); the job row is closed, but this session is not billed',
      sessionId,
      outcome,
    });
  }

  /** BUG-042 — best-effort, like {@link closeStreamJob}: bookkeeping never fails a teardown. */
  private async failStreamJob(sessionId: string, message: string): Promise<void> {
    if (!this.transcriptionJobService) return;
    try {
      await this.transcriptionJobService.failStreamSessionJob(sessionId, message);
    } catch (error) {
      this.logger.warn({
        message: 'stt.stream.job_row_close_failed — the session ended without a summary and its TranscriptionJob row was not closed',
        sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async resolveVoiceProfiles(dto: CreateStreamingSessionRequest): Promise<RuntimeVoiceProfile[]> {
    const spec = dto.resolvedSpec;
    const modelId = spec?.models.embedding?.slug;
    if (!this.voiceProfileService || !dto.userId || !spec?.audioFrontEnd.diarization.enabled || !modelId) return [];
    return this.voiceProfileService.listForRuntime(dto.userId, dto.tenantId, modelId);
  }

  private async sttHeaders(tenantId: string | null | undefined, tenantlessReason: TenantlessReason): Promise<Record<string, string>> {
    const serviceToken = await resolveInternalAccessToken(this.secretsService, 'INTERNAL_ACCESS_TOKEN');
    return internalServiceHeaders({ serviceToken, tenantId, tenantlessReason });
  }

  /** The owner-routed half of a direct call: the C-W8-3 header and the no-keep-alive agent. */
  private routed(router: SttOwnerRouter): AxiosRequestConfig {
    return { headers: { [STT_OWNER_ROUTED_HEADER]: '1' }, httpAgent: router.directHttpAgent };
  }

  /**
   * TASK-1184 W8 (plan §1(c)) — send a per-session call to the worker that holds the session.
   *
   * A 421 means that worker no longer holds it (a takeover since the lookup): look the owner up ONE
   * more time. A second 421, no callable owner, or a call that never reached the worker goes
   * through the Service, unmarked, so the answer is exactly the pre-W8 one. Any other answer from
   * the owner IS the answer (a 404 there is a 404 everywhere).
   */
  private async toOwner<T>(sessionId: string, send: SttSend<T>): Promise<AxiosResponse<T>> {
    const router = this.ownerRouter;
    if (router?.enabled && router.ownerRoutingOn()) {
      for (let attempt = 0; attempt < 2; attempt++) {
        const owner = await router.resolveOwner(sessionId);
        if (!owner) break;
        try {
          return await firstValueFrom(send(owner.baseUrl, this.routed(router)));
        } catch (error) {
          if (statusOf(error) === 421) continue;
          if (!neverReached(error)) throw error;
          this.logDirectFailure(owner, sessionId, error);
          break;
        }
      }
    }
    return firstValueFrom(send(this.sttBaseUrl, {}));
  }

  /**
   * TASK-1184 W8 (plan §1(d)) — create on the less loaded of two random live workers.
   *
   * A worker-scope 429 (that pod is full) tries the other pick; a draining 503 picks again without
   * it; no addresses, or a pick that cannot be reached, leaves it to the Service. Every other
   * answer — a fleet or tenant 429 included — is final and goes to the caller's error mapping.
   */
  private async placeCreate<T>(sessionId: string, send: SttSend<T>): Promise<AxiosResponse<T>> {
    const router = this.ownerRouter;
    // Every DIRECT pod create carries the marker whatever `ownerRouting` says: only a marked create
    // is refused (409) by a worker that sees another's live lease. `ownerRouting` decides the
    // Service fallback's marker and the one owner hop after a 409; OFF with the Service placing is
    // exactly the pre-W8 wire.
    const marked = Boolean(router?.enabled && router.ownerRoutingOn());
    try {
      return await this.placeCreateAttempts(sessionId, send, marked);
    } catch (error) {
      const owned = marked ? sessionOwnedBodyOf(error) : null;
      if (!router || !owned?.ownerWorkerId) throw error;
      // A retried create for a session another worker holds: ONE marked create at the owner, which
      // answers a same-pod duplicate with the live session. No address (draining, gone) or a failed
      // hop is the typed 409 — never a second hop.
      const owner = await router.resolveWorker(owned.ownerWorkerId);
      if (!owner) throw error;
      try {
        return await firstValueFrom(send(owner.baseUrl, this.routed(router)));
      } catch (hopError) {
        this.logDirectFailure(owner, sessionId, hopError);
        throw new SttSessionOwnedException(owned.ownerWorkerId);
      }
    }
  }

  private async placeCreateAttempts<T>(sessionId: string, send: SttSend<T>, marked: boolean): Promise<AxiosResponse<T>> {
    const router = this.ownerRouter;
    const p2c = Boolean(router?.enabled && router.placementMode() === 'p2c');
    if (p2c && router) {
      const tried = new Set<string>();
      let picks: SttWorkerTarget[] = [];
      while (tried.size < MAX_PLACEMENT_ATTEMPTS) {
        if (picks.length === 0) picks = (await router.placementCandidates(new Set(tried))).filter((w) => !tried.has(w.workerId));
        const pick = picks.shift();
        if (!pick) break;
        tried.add(pick.workerId);
        try {
          return await firstValueFrom(send(pick.baseUrl, this.routed(router)));
        } catch (error) {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the axios error shape, as below
          const detail = (error as any)?.response?.data?.detail;
          if (statusOf(error) === 429 && isSttCapacityExceeded(detail) && detail.scope === 'worker') continue;
          if (statusOf(error) === 503 && isSttStreamingDraining(detail)) {
            picks = [];
            continue;
          }
          if (!neverReached(error)) throw error;
          this.logDirectFailure(pick, sessionId, error);
          break;
        }
      }
    }
    return firstValueFrom(send(this.sttBaseUrl, router && (marked || p2c) ? { headers: { [STT_OWNER_ROUTED_HEADER]: '1' } } : {}));
  }

  private logDirectFailure(target: SttWorkerTarget, sessionId: string, error: unknown): void {
    this.logger.warn({
      message: 'stt.stream.direct_call_failed — the STT worker could not be reached at its pod address; using the Service',
      sessionId,
      workerId: target.workerId,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  /**
   * TASK-1184 W8 (C-W8-6, decision b) — refuse a segment/transcript write from an STT worker that
   * lost the session: its `X-Hope-Session-Epoch` is lower than the current lease's. A missing
   * header (an STT pod older than W8), a malformed one, or no session id is accepted.
   */
  async assertSessionEpochCurrent(sessionId: string | undefined, epochHeader: string | undefined): Promise<void> {
    if (!sessionId || epochHeader === undefined || !this.ownerRouter?.enabled || !this.ownerRouter.ownerRoutingOn()) return;
    const raw = epochHeader.trim();
    if (!/^\d+$/.test(raw)) {
      this.logger.warn({ message: 'Ignoring a malformed X-Hope-Session-Epoch header', sessionId });
      return;
    }
    if (await this.ownerRouter.isEpochStale(sessionId, Number(raw))) {
      this.logger.warn({
        message: 'stt.stream.epoch_stale — refused a write from an STT worker that no longer holds the session',
        sessionId,
        code: 'STT_EPOCH_STALE',
      });
      throw new SttEpochStaleException();
    }
  }

  /**
   * Check if the STT streaming module is available and has capacity.
   *
   * A platform capability probe: it asks the STT process about its own
   * capacity, not about any tenant's work, so it DECLARES itself tenant-less
   * rather than borrowing a caller's tenant.
   */
  async checkAvailability(): Promise<StreamingAvailability> {
    try {
      const { data } = await firstValueFrom(
        this.httpService.get<StreamingAvailability>(`${this.sttBaseUrl}/internal/streaming/availability`, {
          timeout: 5000,
          headers: await this.sttHeaders(null, TENANTLESS.CONTROL_PLANE),
        }),
      );
      return data;
    } catch (error) {
      this.logger.warn({
        message: 'Failed to check streaming availability',
        error: error instanceof Error ? error.message : String(error),
      });
      return {
        available: false,
        status: 'unreachable',
        maxConcurrent: 0,
        currentActive: 0,
        availableSlots: 0,
      };
    }
  }

  /**
   * Fetch the STT language-mode catalog + per-mode supported engines.
   *
   * Backend-authoritative source of truth for the SDK picker. The catalog is
   * static, so a short timeout + a safe empty fallback keep this read cheap and
   * non-fatal when STT is briefly unreachable.
   *
   * Platform-wide and identical for every tenant, so — like
   * {@link checkAvailability} — it DECLARES itself tenant-less instead of
   * attaching whichever tenant happened to ask for the picker.
   */
  async getLanguageModes(): Promise<SttLanguageModeCatalog> {
    try {
      const { data } = await firstValueFrom(
        this.httpService.get<SttLanguageModeCatalog>(`${this.sttBaseUrl}/internal/streaming/language-modes`, {
          timeout: 5000,
          headers: await this.sttHeaders(null, TENANTLESS.CONTROL_PLANE),
        }),
      );
      return { modes: data?.modes ?? [] };
    } catch (error) {
      this.logger.warn({
        message: 'Failed to fetch STT language modes',
        error: error instanceof Error ? error.message : String(error),
      });
      return { modes: [] };
    }
  }

  /**
   * TASK-1004 — the catalog judged against an ASR engine CHAIN (`?engines=FMT1,FMT2`, primary
   * first): each mode also carries `levels` and `effective`. Unlike {@link getLanguageModes} this
   * THROWS on any failure (STT answers 422 for a format it does not know), so the caller decides
   * how to degrade rather than mistaking a failure for an empty catalog.
   */
  async fetchLanguageModes(engines: readonly string[]): Promise<SttLanguageModeCatalog> {
    const { data } = await firstValueFrom(
      this.httpService.get<SttLanguageModeCatalog>(`${this.sttBaseUrl}/internal/streaming/language-modes`, {
        timeout: 5000,
        params: { engines: engines.join(',') },
        headers: await this.sttHeaders(null, TENANTLESS.CONTROL_PLANE),
      }),
    );
    return { modes: data?.modes ?? [] };
  }

  /**
   * Create a new streaming session on STT.
   *
   * @returns Session status, or null if at capacity (503)
   */
  async createSession(dto: CreateStreamingSessionRequest): Promise<StreamingSessionStatus | null> {
    // TASK-1184 W8 F9 (OD-W7-47) — memory-based admission, FIRST: a create is the only admission
    // of a new session (resumes and reconnects are WS handshakes on an existing id and never come
    // here), and refusing before the quota and the vendor slot leaves nothing to give back. 429
    // `STT_CAPACITY_EXCEEDED` scope `store_memory`; fail-open on an unbounded or unreadable store.
    this.storeMemory?.assertAdmitsNewSession();

    // TASK-890 — the allowance is checked at OPEN, the one moment where
    // refusing costs nothing: refusing at teardown would bill the work and
    // then complain about it. Scoped to the SESSION's tenant (this method is
    // also reached from tenant-less background paths, which carry the tenant
    // on the DTO rather than in CLS). Kill-switch-gated inside; → 429 over cap.
    await this.entitlements?.assertMeterQuota(dto.tenantId, 'monthlySttSessionSeconds');

    // TASK-998 OD-4 — the tenant's share of the VENDOR's concurrent-socket cap
    // for the provider this session will run on. Checked at OPEN for the same
    // reason the allowance above is: refusing here costs nothing, while
    // discovering it at the vendor costs a failed consultation. Idempotent per
    // `sessionId`, so a resume is never refused by its own slot. Kill-switch
    // gated inside; → 429 over cap, fail-OPEN if Redis cannot answer.
    const asrProvider = asrProviderFromSpec(dto.resolvedSpec);
    await this.providerCapacity?.acquireStreamSlot({ tenantId: dto.tenantId, provider: asrProvider, sessionId: dto.sessionId });

    const voiceProfiles = await this.resolveVoiceProfiles(dto);
    try {
      // The session's own tenant is REQUIRED on the DTO and is already in the body as
      // `tenant_id`; the header is the transport-level half of the same fact.
      const headers = await this.sttHeaders(dto.tenantId, SESSION_TENANTLESS_REASON);
      const timeout = this.sessionCreateTimeoutMs();
      const { data } = await this.placeCreate(dto.sessionId, (baseUrl, routed) =>
        this.httpService.post<StreamingSessionStatus>(
          `${baseUrl}/internal/streaming/sessions`,
          {
            session_id: dto.sessionId,
            tenant_id: dto.tenantId,
            consultation_id: dto.consultationId,
            sample_rate: dto.sampleRate ?? 16000,
            microphone_id: dto.microphoneId,
            user_id: dto.userId,
            language: dto.language ?? null,
            // End-user language mode; STT resolves it against the
            // session engine and 422s a mode no configured engine can serve.
            language_mode: dto.languageMode ?? null,
            // TASK-1004 — who declared it, for the receipt. Sent only beside a mode; without one
            // STT stamps `agent`/`default` itself.
            ...(dto.languageMode && dto.languageModeSource ? { language_mode_source: dto.languageModeSource } : {}),
            // Pre-start default-provider selection. STT opens the
            // session on the fallback engine when 'fallback' and a fallback is
            // configured; otherwise proceeds on primary (fail-open).
            start_on: dto.startOn ?? null,
            audio_bucket_name: dto.audioBucketName,
            // Per-tenant storage descriptor (DEDICATED tenants only; null/omitted
            // for SHARED). snake_case keys already match the Python worker schema.
            storage: dto.storage ?? null,
            // The chain's cloud credentials, resolved from `AiProviderConnection`.
            // Held by the session runtime in memory only; NEVER logged.
            provider_overrides: dto.providerOverrides ?? null,
            // The session's ONE selector: the gateway-resolved ASR spec, which carries
            // its own fallback chain. No pipeline id rides beside it (TASK-1006).
            resolved_spec: dto.resolvedSpec,
            // TASK-887 — the end-user's enrolled profiles for THIS agent's embedding model.
            // Resolved here, not in `apps/stt`: the runtime holds no database connection on
            // the agent path, and only the gateway knows the session's user and tenant.
            voice_profiles: voiceProfiles.length > 0 ? voiceProfiles : null,
            // The agent's governance for the FAILURE-DRIVEN auto switch
            // (`resolvedSpec.fallback.autoSwitch` / `switchAfterConsecutiveFailures`).
            // `null` means "use the controller default"; `?? null` (not a
            // truthiness guard) so an explicit `false` survives.
            auto_switch_enabled: dto.autoSwitchEnabled ?? null,
            consecutive_failure_threshold: dto.consecutiveFailureThreshold ?? null,
            // TASK-1169 — sent only when the chain left the platform default out; apps/stt then
            // answers a run-out with the PLATFORM_DEFAULTS_OFF code. Top level, never in the spec.
            ...(dto.platformDefaultsOff ? { platform_defaults_off: true } : {}),
            // TASK-1184 W4 — the tenant's resolved fleet share; apps/stt enforces it across every
            // worker (Redis) and answers 429 STT_CAPACITY_EXCEEDED over it. Omitted = no cap.
            ...(typeof dto.tenantMaxStreams === 'number' && dto.tenantMaxStreams > 0 ? { tenant_max_streams: dto.tenantMaxStreams } : {}),
            // Dual-/multi-mic source count: STT stores it and
            // echoes it on the teardown summary so the usage row is repriceable.
            channel_count: dto.channelCount ?? 1,
          },
          withRouting({ timeout, headers }, routed),
        ),
      );

      this.logger.log({
        message: 'Streaming session created',
        sessionId: dto.sessionId,
        status: data.status,
      });

      // TASK-999 — the session exists on STT; give it its durable row. Awaited so
      // the row is in place before the caller can start streaming (and before a
      // fast teardown could look for it), but it cannot throw: see
      // `recordStreamJobOpen`.
      await this.recordStreamJobOpen(dto);

      return {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        sessionId: data.sessionId ?? (data as any).session_id,
        status: data.status,
        reason: data.reason,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        maxConcurrent: data.maxConcurrent ?? (data as any).max_concurrent,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        currentActive: data.currentActive ?? (data as any).current_active,
        // The engine STT actually opened on — the client's only honest baseline:
        // it differs from what was asked for whenever the caller chose
        // `startOn: 'fallback'` or the primary ASR failed to load at create. Left
        // undefined against an older STT that does not echo it — a new gateway
        // must not invent a baseline.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        activeEngine: data.activeEngine ?? (data as any).active_engine,
        // TASK-991 — whether STT actually registered a pushed voice profile. Left
        // undefined against an older STT that predates the echo, same as
        // activeEngine above.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        voiceProfileSeeded: data.voiceProfileSeeded ?? (data as any).voice_profile_seeded,
        // TASK-1004 — the language receipt, camelCased; omitted when STT sent none (or a bad one).
        ...languageResolutionOf(data),
      };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } catch (error: any) {
      // TASK-998 OD-4 — the slot was taken BEFORE this POST, and neither exit
      // below produces a session anyone will tear down, so give it straight
      // back. Without this the TTL would eventually reclaim it, but a run of
      // failed opens (an STT pod restart, a capacity 503 storm) would meanwhile
      // eat the tenant's whole concurrent-stream allocation with sessions that
      // never existed.
      await this.providerCapacity?.releaseStreamSlot(dto.sessionId);

      // TASK-1184 W4 (OD-5/OD-19) — over capacity is refused EXPLICITLY: a typed 429 with the
      // scope that is full and STT's retry hint (also the gateway's `Retry-After`).
      if (error?.response?.status === 429 && isSttCapacityExceeded(error.response?.data?.detail)) {
        const refused = SttCapacityExceededException.fromSttDetail(error.response.data.detail);
        this.logger.warn({
          message: 'STT streaming session refused: at capacity',
          code: 'STT_CAPACITY_EXCEEDED',
          scope: refused.scope,
          retryAfterSeconds: refused.retryAfterSeconds,
          tenantId: dto.tenantId,
          sessionId: dto.sessionId,
        });
        throw refused;
      }

      // TASK-1184 W8 (C-W8-3) — placeCreate already followed the owner once; a 409 reaching here
      // means no owner address or a failed hop: surface it typed, with the owner named.
      const owned = sessionOwnedBodyOf(error);
      if (owned) {
        this.logger.warn({
          message: 'STT session create refused: held by another worker',
          sessionId: dto.sessionId,
          ownerWorkerId: owned.ownerWorkerId,
        });
        throw new SttSessionOwnedException(owned.ownerWorkerId);
      }

      if (error?.response?.status === 503) {
        // STT's streaming module is not started (it is retrying). Not a capacity answer: say so,
        // here and to the caller, rather than let the controller report "at capacity".
        if (isSttStreamingUnavailable(error.response?.data?.detail)) {
          this.logger.warn({
            message: 'STT streaming module not started',
            sessionId: dto.sessionId,
          });
          throw new SttStreamingUnavailableException();
        }

        // TASK-1169 AC-18 — every engine the tenant allows failed and the platform default was
        // left out of the chain. Not "at capacity": name the cause so the caller can act on it.
        if (error.response?.data?.detail?.code === PLATFORM_DEFAULTS_OFF) {
          this.logger.warn({
            message: 'STT streaming session create ran out of engines; platform defaults are off',
            code: PLATFORM_DEFAULTS_OFF,
            reason: PLATFORM_DEFAULTS_OFF_REASON,
            tenantId: dto.tenantId,
            taskKey: 'stt.transcribe',
            sessionId: dto.sessionId,
          });
          throw new PlatformDefaultsOffException('stt.transcribe', dto.resolvedSpec?.agent?.slug ?? 'unknown', error);
        }

        // Draining is its own answer: a retry reaches another worker, and nothing is full.
        if (isSttStreamingDraining(error.response?.data?.detail)) {
          this.logger.warn({ message: 'STT streaming worker draining', sessionId: dto.sessionId });
          throw new SttStreamingDrainingException();
        }

        // Any other 503 (at capacity, an older STT) → return null (not an error)
        this.logger.warn({
          message: 'STT streaming at capacity',
          sessionId: dto.sessionId,
          detail: error.response?.data?.detail,
        });
        return null;
      }

      this.logger.error({
        message: 'Failed to create streaming session',
        sessionId: dto.sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }

  /**
   * Get the status of an existing streaming session.
   *
   * `tenantId` is threaded by callers that hold one (the compat gateway
   * resolves it from the session binding before handshake); omitted only on
   * paths whose envelope genuinely carries no tenant.
   */
  async getSessionStatus(sessionId: string, tenantId?: string | null): Promise<StreamingSessionStatus | null> {
    // TASK-998 OD-4 — opportunistic slot refresh. Not the intended steady-state
    // heartbeat (that is the WS gateway's own ~20 s tick, a follow-up owned by
    // the lane that owns `SttWsGateway`); it simply means a session anyone is
    // still polling cannot age out of the concurrency set under it. Never
    // throws, and never gates the read.
    void this.providerCapacity?.heartbeatStreamSlot(sessionId);
    try {
      const headers = await this.sttHeaders(tenantId, SESSION_TENANTLESS_REASON);
      const { data } = await this.toOwner(sessionId, (baseUrl, routed) =>
        this.httpService.get<StreamingSessionStatus>(
          `${baseUrl}/internal/streaming/sessions/${sessionId}`,
          withRouting({ timeout: 5000, headers }, routed),
        ),
      );

      return {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        sessionId: data.sessionId ?? (data as any).session_id,
        status: data.status,
        reason: data.reason,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        maxConcurrent: data.maxConcurrent ?? (data as any).max_concurrent,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        currentActive: data.currentActive ?? (data as any).current_active,
        ...languageResolutionOf(data),
      };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } catch (error: any) {
      if (error?.response?.status === 404) {
        return null;
      }
      throw error;
    }
  }

  /**
   * Trigger a mid-session engine switch.
   *
   * Bidirectional for user-initiated switches: POSTs `{ target }` to the apps/stt
   * internal switch route, which XADDs a `SWITCH_TO_FALLBACK` control message
   * (carrying the target) onto the session's control stream; the in-session
   * `EngineSwitchController` performs the seamless engine swap. 404 (unknown
   * session) and 409 (target unavailable — no fallback, primary never loaded, or
   * already on that engine) are surfaced to the caller.
   */
  async switchProvider(sessionId: string, target: 'primary' | 'fallback', tenantId?: string | null): Promise<void> {
    const headers = await this.sttHeaders(tenantId, SESSION_TENANTLESS_REASON);
    await this.toOwner(sessionId, (baseUrl, routed) =>
      this.httpService.post(
        `${baseUrl}/internal/streaming/sessions/${sessionId}/switch`,
        { target },
        withRouting({ timeout: 5000, headers }, routed),
      ),
    );
    this.logger.log({ message: 'Streaming session engine switch requested', sessionId, target });
  }

  /**
   * Back-compat alias for `switchProvider(sessionId, 'fallback')`.
   */
  async switchToFallback(sessionId: string, tenantId?: string | null): Promise<void> {
    await this.switchProvider(sessionId, 'fallback', tenantId);
  }

  /**
   * Remove a streaming session (triggers finalization on STT).
   *
   * A REAL teardown now returns a usage-attribution summary
   * (see `StreamingSessionTeardownSummary`), which this emits as one
   * `transcribe.stream` ledger row per ENGINE segment (SESSION_SECOND +
   * AUDIO_SECOND each) through `IUsageLedgerService` — one row for a session
   * that never switched engines, one per engine for a session that did. The idempotent "already gone" branch (204, no
   * body) has nothing to emit — a prior successful call already did (or
   * never got the chance to, in which case there is genuinely no usage to
   * record). `interrupted` is entirely a GATEWAY-side decision (STT has no
   * concept of it): pass `true` from an abort path (resume-grace expiry,
   * shutdown) and leave it `false` (the default) for an explicit close —
   * ws-b-contract.md 's "THE ABORT RULE": both use the SAME idempotency
   * key, so a duplicate teardown is a no-op at the ledger, never a double
   * charge.
   */
  async removeSession(sessionId: string, interrupted = false, tenantId?: string | null, options: RemoveSessionOptions = {}): Promise<void> {
    // TASK-998 OD-4 — give the vendor-capacity slot back. FIRST, because the STT
    // teardown below can throw (and the four callers of this method treat that
    // as retryable): holding a socket slot for a session that is provably over
    // would shrink the tenant's live capacity by one until the TTL swept it.
    // Releases by `sessionId` alone — the provider and tenant come from the
    // reverse index the limiter wrote at acquire, because most teardown paths
    // (the SIGTERM sweep, the Redis removal-retry drain, the compat gateway)
    // never saw the resolved ASR spec. Best-effort by contract; it cannot throw.
    await this.providerCapacity?.releaseStreamSlot(sessionId);

    let summary: StreamingSessionTeardownSummary | undefined;
    let teardownStatus = 'unknown';
    try {
      const headers = await this.sttHeaders(tenantId, SESSION_TENANTLESS_REASON);
      const response = await this.toOwner(sessionId, (baseUrl, routed) =>
        this.httpService.delete<StreamingSessionTeardownSummary | undefined>(
          `${baseUrl}/internal/streaming/sessions/${sessionId}`,
          withRouting({ timeout: this.sessionTeardownTimeoutMs(), headers }, routed),
        ),
      );
      teardownStatus = String(response.status);
      // TASK-985 (D8 §1.5) — a 200 carries the teardown summary. Since the STT-side teardown
      // STASH landed, that now includes the case where ANOTHER finalizer (the control-path
      // FINALIZE, the final audio frame) already tore the session down: the route pops the
      // stashed summary and answers 200 instead of the bare 204 it used to. That is what
      // restores the `transcribe.stream` row on an ordinary clean stop — the sequence
      // control-FINALIZE-then-DELETE previously produced NO ledger row at all — and it is what
      // keeps `interrupted` a GATEWAY decision: STT has no notion of it, and the reaper's
      // hard-coded `interrupted=True` is the wrong answer for a session the clinician stopped.
      summary = response.status === 200 ? response.data : undefined;

      this.logger.log({
        message: 'Streaming session removed',
        sessionId,
      });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } catch (error: any) {
      if (error?.response?.status === 404) {
        this.logger.debug({
          message: 'Session already removed',
          sessionId,
        });
        // BUG-042 — STT no longer has the session (its own reaper or TTL got there first), so no
        // summary will ever come. Without this the row stayed PROCESSING ("Running") for good.
        await this.failStreamJob(sessionId, 'STT answered 404 at teardown: the session was already gone, so no usage summary exists.');
        return;
      }
      throw error;
    }

    if (summary) {
      // TASK-999 — close the row FIRST: it hands back this session's own
      // `resolvedSpec`, which is the only thing that can turn a per-segment
      // engine name into the ASR model the usage row has always stamped `null`.
      const closed = await this.closeStreamJob(summary);
      await this.emitStreamingUsage(summary, interrupted, closed?.resolvedSpec ?? null, closed?.captureGroupId ?? null);
      return;
    }

    // TASK-985 (D8 §8 N-5) — a teardown with no summary emits NO ledger row, and until now
    // that was indistinguishable from a teardown that had nothing to bill: `removeSession`
    // treated HTTP 204 and "no summary built" identically, with no warn and no counter. WARN
    // rather than ERROR because ONE case is legitimate — an idempotent second teardown, whose
    // first call already emitted — and the counter is what makes the two separable in
    // aggregate: a rate that tracks session starts is a metering outage, an occasional one is
    // the idempotent path.
    sttStreamTeardownSummaryMissingTotal.inc({ status: teardownStatus });
    // TASK-1092 X7 — NOT a close path. This branch is the LOSER of two concurrent DELETEs for one
    // session (STT hands the 200 + summary to one and a bare 204 to the other), so the row is, or is
    // about to be, completed by the request that holds the summary; failing it here raced that write
    // and flipped a clean, metered stop to FAILED/STT_SESSION_GONE. A row nobody ever summarises is
    // the reaper's (stt-job-reaper), and a 404 — the session truly gone — still fails it above.
    this.logger.warn({
      message: 'Streaming teardown returned no usage summary — no transcribe.stream row was emitted for this session',
      sessionId,
      status: teardownStatus,
      interrupted,
      retryAfterFailure: options.retryAfterFailure === true,
    });

    // TASK-1184 W12 (F-E14-8) — the X7 reasoning above holds for a FIRST attempt only. A gateway retry
    // runs because an earlier DELETE for this session failed (E-14 r3: timed out at 30 s while STT
    // spent ~61 s on the tail flush, then handed the summary to that abandoned request), so no request
    // is left holding a summary and nobody else will close the row: close it here.
    if (options.retryAfterFailure === true) {
      await this.closeStreamJobWithoutSummary(sessionId);
    }
  }

  /**
   * The engine segments to bill, newest wire shape first.
   *
   * TASK-874 — `apps/stt` now reports one entry per `(engine, deployment)` pair
   * that actually served, so a session that failed over to the platform fallback
   * bills its BYO minutes as `BYOK` and its fallback minutes as `CLOUD` instead
   * of attributing the whole session to whichever engine finished. An STT that
   * predates the field sends none, and the top-level scalars — which are exactly
   * today's whole-session attribution — stand in, so metering is unchanged
   * against an older worker.
   *
   * A zero-duration segment is dropped: a create-time fallback (the primary
   * failed to LOAD) must never bill an engine that never ran.
   */
  private static usageSegments(summary: StreamingSessionTeardownSummary): StreamingUsageSegment[] {
    const declared =
      summary.segments && summary.segments.length > 0
        ? summary.segments
        : summary.engine && summary.deployment
          ? [
              {
                engine: summary.engine,
                deployment: summary.deployment,
                audio_seconds: summary.audio_seconds,
                session_seconds: summary.session_seconds,
                // TASK-958 — the scalar fallback carries the scalar connection, so a
                // sender that reports no segments still attributes its one row.
                connection_id: summary.connection_id ?? null,
              },
            ]
          : [];
    return declared.filter((segment) => segment.engine && segment.deployment && (segment.audio_seconds > 0 || segment.session_seconds > 0));
  }

  /**
   * Build and record the `transcribe.stream` usage rows from a teardown
   * summary. Never throws — emission is a metering side effect of work
   * already done and must never surface a failure to (or block) the caller
   * that just finished tearing the session down.
   *
   * ONE ledger batch per engine segment. The chronologically first segment keeps
   * the unchanged `stt:session:<id>` key, so a session that never switched emits
   * a byte-identical row to before (and no rolling-deploy double-bill hazard);
   * later segments append their ordinal. Both keys stay intent-derived — the
   * ordinal is the engine's first-appearance position in a session, never a
   * counter minted at emission time.
   */
  private async emitStreamingUsage(
    summary: StreamingSessionTeardownSummary,
    interrupted: boolean,
    resolvedSpec: unknown = null,
    rowCaptureGroupId: string | null = null,
  ): Promise<void> {
    // TASK-1100 OD-5 — the job row is the durable carrier (a teardown may run on another pod).
    const captureGroupId = rowCaptureGroupId;
    if (!this.usageLedgerService) {
      return;
    }
    // Never guess a provider — no resolved engine means no ASR model was
    // ever loaded for this session (e.g. it failed before load), so there
    // is nothing meaningful to bill against (mirrors the batch path).
    const segments = StreamingSessionService.usageSegments(summary);
    if (segments.length === 0) {
      // TASK-985 (N-5) — the OTHER way a metered session ends with no ledger row: a summary
      // arrived but carried no billable segment. Legitimate for a session that failed before
      // any model loaded; a metering outage if it happens to sessions that transcribed. Same
      // counter, a distinct `status`, so the two are separable without a code read.
      sttStreamTeardownSummaryMissingTotal.inc({ status: 'no-segments' });
      return;
    }
    const baseKey = UsageIdempotencyKey.sttStreamSession(summary.session_id);

    try {
      for (const [index, segment] of segments.entries()) {
        const costBasis = segment.deployment === 'BYOK' ? AiCostBasis.BYOK_NOTIONAL : undefined;
        const common = {
          tenantId: summary.tenant_id,
          sessionId: summary.session_id,
          consultationId: summary.consultation_id ?? null,
          doctorId: summary.user_id ?? null,
          idempotencyKey: index === 0 ? baseKey : `${baseKey}:${index}`,
          occurredAt: summary.closed_at,
          capability: AiCapability.STT,
          operation: 'transcribe.stream' as const,
          provider: segment.engine,
          // TASK-999 — the ASR model that actually served THIS segment, resolved
          // from the session's own `resolvedSpec` (carried on its job row). It was
          // a hardcoded `null`, which made every streaming row unattributable to a
          // model on a cost surface. Still `null` — never guessed — when there is
          // no row, no spec, or an engine that matches no chain entry.
          model: resolveServedBy(resolvedSpec, segment.engine)?.modelSlug ?? null,
          deployment: AiDeploymentKind[segment.deployment as keyof typeof AiDeploymentKind],
          ...(costBasis ? { costBasis } : {}),
          // TASK-958 D-7 — PER SEGMENT, not per session: a session that failed over
          // from one of the tenant's accounts to another bills two rows, and each
          // must name the account it actually spent.
          connectionId: segment.connection_id ?? null,
          attributesJson: {
            engine: segment.engine,
            // The session's runtime key (the resolved ASR agent version) — provenance.
            pipelineId: summary.pipeline_id,
            languageMode: summary.language_mode ?? null,
            // Real dual-/multi-mic signal from the teardown summary;
            // defaults to 1 for a single mic or an older STT that omits it.
            channelCount: summary.channel_count ?? 1,
            streamKind: 'ws',
            interrupted,
            // TASK-1100 OD-5 — present ONLY for a grouped member, so an ungrouped row is
            // byte-identical to today. `micId` is a device label and is not on the allow-list.
            ...(captureGroupId ? { captureGroupId } : {}),
            // TASK-957 F-8 — WHY. Not read from the teardown summary: the
            // streaming plane has ONE entrance, the consultation SDK's live
            // socket, and no agent route streams (`POST /agents/:slug/
            // transcriptions` is the batch job path and carries its own
            // AGENT_INVOCATION). Letting the worker declare it would invite a
            // second answer to a question that structurally has one.
            trigger: 'CONSULTATION' as UsageTrigger,
            // NOT a segment index/count: `attributesJson` is a closed PHI
            // allow-list (`usageLedger/usage-attributes.ts`) and a key that is
            // not declared there is REJECTED at emission, not dropped. A
            // failed-over session is already countable without one — its rows
            // share `sessionId` and differ in `provider`/`deployment`.
          },
        };

        // TASK-959 §3.2/§4.2 — this segment's OWN occupancy seconds and bytes, appended by the
        // ONE shared helper (`usageLedger/compute-units.ts`) because this loop is what BUILDS
        // the batch. Per segment, not per session: a cloud leg occupied this service's CPU
        // waiting on the vendor while a self-hosted leg of the same session held a real
        // accelerator, so the two bill different units.
        const { batch, platformBatch } = appendComputeAndByteUnits(
          {
            common,
            units: [
              { unit: AiUsageUnit.SESSION_SECOND, quantity: segment.session_seconds },
              { unit: AiUsageUnit.AUDIO_SECOND, quantity: segment.audio_seconds },
            ],
          },
          {
            seconds: segment.processing_seconds,
            device: segment.device,
            requestBytes: segment.request_bytes,
            responseBytes: segment.response_bytes,
            byteSource: segment.byte_source,
            // TASK-1188 P3-OD-2 — the vLLM pool's measured decode, its own compute row.
            remoteEngineMs: segment.engine_ms,
            remoteEngineDevice: segment.engine_device,
          },
        );

        await this.usageLedgerService.recordUsage(batch);

        // The one sanctioned mixed-basis case: a BYOK leg's vendor minutes are
        // the tenant's, but the CPU this service burned CALLING the vendor is the
        // platform's. `costBasis` is a `common` field, so the second basis is a
        // second batch on the SAME per-segment key — `expandUsageBatch` appends
        // `:<UNIT>`, so the rows stay distinct without a new key.
        if (platformBatch) {
          await this.usageLedgerService.recordUsage(platformBatch);
        }
      }
    } catch (error) {
      this.logger.error({
        message: 'stt.stream.usage_emit_failed — session torn down but the transcribe.stream usage row was not recorded',
        sessionId: summary.session_id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Push-back entry for the STT idle reaper.
   *
   * Normally the gateway learns a session's usage from the DELETE-teardown
   * response and calls {@link emitStreamingUsage} itself. But when the gateway
   * crashed and its removal retries were exhausted, the STT-side inactivity
   * reaper is the one that finalizes the session — it builds a teardown summary
   * that no `removeSession()` caller ever receives, and POSTs it here instead
   * (via `POST /internal/stt/streaming/usage`). Idempotent: the ledger key is
   * `sttStreamSession(sessionId)`, so a push-back that races a late DELETE
   * teardown is a no-op, never a double bill.
   */
  async recordStreamingUsageFromSummary(summary: StreamingSessionTeardownSummary, interrupted: boolean): Promise<void> {
    // TASK-999 — same two steps as `removeSession`'s summary branch. Idempotent
    // on both halves: `completeStreamSessionJob` writes nothing to a row another
    // teardown already closed (and still returns its `resolvedSpec`), and the
    // ledger key is unchanged, so a push-back racing a late DELETE is a no-op
    // rather than a second row or a second bill.
    const closed = await this.closeStreamJob(summary);
    await this.emitStreamingUsage(summary, interrupted, closed?.resolvedSpec ?? null, closed?.captureGroupId ?? null);
  }
}
