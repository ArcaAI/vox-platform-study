import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  CoreDatabaseService,
  InferenceEngineEntity,
  InferenceEngineRepository,
  ResourceType,
  SYSTEM_TENANT_ID,
  SysEventType,
  generateId,
} from '@arcaai/domains';
import { INFERENCE_ENGINE_STATUS } from './inference-engine.constants';

/** What one connection probe said: the `ProbeVerdict` of the TASK-1166 sweep, structurally. */
export interface EngineProbeVerdict {
  status: 'HEALTHY' | 'UNREACHABLE' | 'NOT_TESTED';
  detail: { errorClass: string | null; httpStatus: number | null };
}

export interface EngineStatusStep {
  status: string;
  consecutiveFailures: number;
  transition: boolean;
}

/**
 * TASK-1188 P2-OD-3 — the hysteresis rule, pure. `null` = say nothing (an untested probe is no
 * evidence; a RETIRED engine is an admin's decision the probe never overrides).
 */
export function nextEngineStatus(current: string, failures: number, verdict: EngineProbeVerdict, degradedAfter: number): EngineStatusStep | null {
  if (current === INFERENCE_ENGINE_STATUS.RETIRED || verdict.status === 'NOT_TESTED') return null;
  if (verdict.status === 'HEALTHY') {
    return { status: INFERENCE_ENGINE_STATUS.HEALTHY, consecutiveFailures: 0, transition: current !== INFERENCE_ENGINE_STATUS.HEALTHY };
  }
  const consecutiveFailures = failures + 1;
  const status = consecutiveFailures >= degradedAfter ? INFERENCE_ENGINE_STATUS.DEGRADED : current;
  return { status, consecutiveFailures, transition: status !== current };
}

const failuresOf = (detail: unknown): number => {
  const value = detail !== null && typeof detail === 'object' ? (detail as Record<string, unknown>).consecutiveFailures : undefined;
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : 0;
};

/**
 * TASK-1188 P2-OD-3 — writes an engine's status from the probe the EXISTING TASK-1166 connection
 * health sweep already ran against the connection the engine owns. No job of its own.
 *
 * The write is the three status columns only (`InferenceEngineRepository.writeStatus`): machine
 * state, so `_version` and `updatedAt` never move, and the statement itself refuses a RETIRED row.
 * `statusDetail` keeps `{ errorClass, httpStatus, consecutiveFailures }` and never a message, URL or
 * body. A transition is a sys-event on the SYSTEM tier (the sweep has no request context).
 */
@Injectable()
export class InferenceEngineHealthRecorder {
  private readonly logger = new Logger(InferenceEngineHealthRecorder.name);

  constructor(
    private readonly engineRepository: InferenceEngineRepository,
    @Inject('CORE_DATABASE_SERVICE') private readonly databaseService: CoreDatabaseService,
    @Optional() private readonly eventEmitter?: EventEmitter2,
  ) {}

  /** The engines owning any of the swept connections, from ONE query. */
  async enginesFor(connectionIds: string[]): Promise<Map<string, InferenceEngineEntity>> {
    const engines = await this.engineRepository.findByConnectionIds(connectionIds, this.databaseService.baseClient);
    return new Map(engines.map((engine) => [engine.connectionId, engine]));
  }

  /** Apply one probe verdict. Returns false when a write was due and failed (logged, never raised). */
  async record(engine: InferenceEngineEntity, verdict: EngineProbeVerdict, now: Date, degradedAfter: number): Promise<boolean> {
    const step = nextEngineStatus(engine.status, failuresOf(engine.statusDetail), verdict, degradedAfter);
    if (!step) return true;
    try {
      await this.engineRepository.writeStatus(
        engine.id,
        {
          status: step.status,
          statusChangedAt: step.transition ? now : null,
          statusDetail: {
            errorClass: verdict.detail.errorClass,
            httpStatus: verdict.detail.httpStatus,
            consecutiveFailures: step.consecutiveFailures,
          },
        },
        this.databaseService.baseClient,
      );
    } catch (error) {
      // swallow-ok: the connection's own health write already landed; the next sweep retries this one.
      this.logger.error({
        message: 'Inference engine status write failed',
        engineId: engine.id,
        errorClass: error instanceof Error ? error.constructor.name : 'unknown',
      });
      return false;
    }
    if (step.transition) {
      this.eventEmitter?.emit(SysEventType.ResourceUpdated, {
        id: generateId(),
        type: SysEventType.ResourceUpdated,
        resourceType: ResourceType.InferenceEngine,
        resourceId: engine.id,
        tenantId: SYSTEM_TENANT_ID,
        data: {
          slug: engine.slug,
          previousStatus: engine.status,
          status: step.status,
          consecutiveFailures: step.consecutiveFailures,
          errorClass: verdict.detail.errorClass,
          action: 'engine-status-changed',
        },
      });
    }
    return true;
  }
}
