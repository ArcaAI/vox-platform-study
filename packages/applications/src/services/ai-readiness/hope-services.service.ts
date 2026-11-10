import { Inject, Injectable } from '@nestjs/common';
import { AiDeploymentKind, AiModelEntity, AiModelRepository, ModelTaskType, ResourceStatusType, SYSTEM_TENANT_ID } from '@arcaai/domains';
import { IProviderConnectionService } from '../ai-provider-connection/IProviderConnectionService';
import type { ProviderService } from '../ai-provider-connection/constants';
import { HOPE_SERVICE_IDS } from './dto/hope-services.response';
import type { HopeServiceId, HopeServiceResponse, HopeServicesResponse, HopeServiceStatus } from './dto/hope-services.response';
import { providerTypeLabelOf } from './hope-services.labels';
import { IHopeServicesService } from './IHopeServicesService';
import { IInferenceReadinessService } from './IInferenceReadinessService';
import { STT_BATCH_QUEUE_LAYOUT, STT_BATCH_WORKER_TTL_SECONDS } from './inference-readiness.constants';
import type { InferenceReadinessSnapshot, ReadinessServiceEntry } from './inference-readiness.types';

/**
 * Heartbeat key per HTTP service (the gateway cron). The STT batch worker has none there: it is read
 * from `snapshot.sttBatch` (TASK-1170).
 */
const HEARTBEAT_KEY: Record<HopeServiceId, string | null> = { stt: 'stt', 'stt-worker': null, nlp: 'nlp', guardrail: 'guardrail', tts: 'tts' };

/** The connection plane a service's models are reached through, when there is one. */
const CONNECTION_SERVICE: Partial<Record<HopeServiceId, ProviderService>> = { stt: 'stt', 'stt-worker': 'stt', tts: 'tts' };

const ASR_TASKS: readonly string[] = [ModelTaskType.AUTOMATIC_SPEECH_RECOGNITION];
const TTS_TASKS: readonly string[] = [ModelTaskType.TEXT_TO_SPEECH, ModelTaskType.TEXT_TO_AUDIO];

/** Which catalogue rows a service serves. NLP is by `servedBy` (its task types are many); the rest by task type. */
/**
 * The models a HOPE service RUNS. Only self-hosted rows: a cloud vendor model of the same task
 * (Azure Speech, OpenAI, Sarvam …) is served by that vendor, never by the HOPE service, and must
 * neither be listed nor count towards the service's readiness.
 */
const selfHosted = (m: AiModelEntity): boolean => m.deploymentKind !== AiDeploymentKind.CLOUD;
const SERVES: Record<HopeServiceId, (m: AiModelEntity) => boolean> = {
  stt: (m) => selfHosted(m) && ASR_TASKS.includes(m.taskType),
  'stt-worker': (m) => selfHosted(m) && ASR_TASKS.includes(m.taskType),
  tts: (m) => selfHosted(m) && TTS_TASKS.includes(m.taskType),
  guardrail: (m) => selfHosted(m) && m.taskType === ModelTaskType.GUARDRAIL,
  nlp: (m) => selfHosted(m) && m.servedBy === 'nlp' && m.taskType !== ModelTaskType.GUARDRAIL,
};

const NOT_READY = new Set(['engine_down', 'weights_missing']);

/** `hope_env.BuildInfoReader`'s fallback when no build info exists: not a version (TASK-1173 OD-3). */
const UNREPORTED_VERSION = '0.0.0-unknown.unknown';
const normaliseVersion = (v: string | null | undefined): string | null => (!v || v === UNREPORTED_VERSION ? null : v);

/**
 * HopeServicesService — TASK-1168 OD-4. Reads NOTHING live: status is the stored
 * readiness snapshot, models are the SYSTEM catalogue (one read), connections are
 * one list per connection plane. Versions, the batch worker and the `stt_batch` queue come
 * from the same snapshot (TASK-1170).
 */
@Injectable()
export class HopeServicesService implements IHopeServicesService {
  constructor(
    @Inject(IInferenceReadinessService) private readonly readiness: IInferenceReadinessService,
    private readonly aiModelRepository: AiModelRepository,
    @Inject(IProviderConnectionService) private readonly connections: IProviderConnectionService,
  ) {}

  async get(): Promise<HopeServicesResponse> {
    const [snapshot, catalogue, sttConnections, ttsConnections] = await Promise.all([
      this.readiness.getSnapshot(),
      this.aiModelRepository.findAll({
        filters: { tenantId: SYSTEM_TENANT_ID, resourceStatus: { in: [ResourceStatusType.ENABLED, ResourceStatusType.DISABLED] } },
        sort: [{ name: 'asc' }],
        // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the repository filter type is narrower than the Prisma `where` it forwards
      } as any),
      this.connections.list('stt', SYSTEM_TENANT_ID),
      this.connections.list('tts', SYSTEM_TENANT_ID),
    ]);
    const byPlane: Partial<Record<ProviderService, Awaited<ReturnType<IProviderConnectionService['list']>>>> = {
      stt: sttConnections,
      tts: ttsConnections,
    };

    const services = HOPE_SERVICE_IDS.map((id) => {
      const models = catalogue.filter(SERVES[id]);
      return this.assemble(id, snapshot, models, byPlane[CONNECTION_SERVICE[id] as ProviderService] ?? []);
    });
    return { services, checkedAt: snapshot?.checkedAt ?? null };
  }

  private assemble(
    id: HopeServiceId,
    snapshot: InferenceReadinessSnapshot | null,
    models: AiModelEntity[],
    planeConnections: Array<{ id: string; slug: string; name: string | null; provider: string }>,
  ): HopeServiceResponse {
    const heartbeatKey = HEARTBEAT_KEY[id];
    const entry = heartbeatKey ? snapshot?.services.find((s) => s.key === heartbeatKey) : undefined;
    const { status, detail } = id === 'stt-worker' ? this.workerStatus(snapshot, models) : this.status(snapshot, entry, models);

    // A self-hosted connection the service's own models are served through (the HOPE vLLM pool for
    // the vLLM Whisper build). In-process models (provider `built-in`) are reached through none.
    const servedElsewhere = models.filter((m) => m.provider !== 'built-in');
    const via =
      planeConnections.find((c) => servedElsewhere.some((m) => m.sourceConnectionId === c.id)) ??
      planeConnections.find((c) => servedElsewhere.some((m) => m.provider === c.provider));

    return {
      id,
      status,
      detail,
      version: normaliseVersion(id === 'stt-worker' ? snapshot?.sttBatch?.worker?.version : entry?.version),
      checkedAt: status === 'NOT_CHECKED' ? null : (snapshot?.checkedAt ?? null),
      models: models.map((m) => ({ id: m.id, slug: m.slug, name: m.name ?? null })),
      reachedThrough: via ? { connectionId: via.id, slug: via.slug, name: via.name ?? providerTypeLabelOf(via.provider) ?? via.slug } : null,
      queue: id === 'stt-worker' ? this.queue(snapshot) : null,
    };
  }

  /** AC-12/13/15: reported whatever the worker's state — a backlog matters most when nobody drains it. */
  private queue(snapshot: InferenceReadinessSnapshot | null): NonNullable<HopeServiceResponse['queue']> {
    const queue = snapshot?.sttBatch?.queue;
    const depth = queue?.depth ?? null;
    const oldest = queue?.oldestEnqueuedAt ? Date.parse(queue.oldestEnqueuedAt) : NaN;
    const oldestAgeMs = snapshot && Number.isFinite(oldest) ? Math.max(0, Date.parse(snapshot.checkedAt) - oldest) : null;
    return { name: STT_BATCH_QUEUE_LAYOUT.queue, depth, oldestAgeMs };
  }

  /** AC-10/11: live heartbeat keys → HEALTHY; none → UNREACHABLE; not looked (or no observation) → NOT_CHECKED. */
  private workerStatus(snapshot: InferenceReadinessSnapshot | null, models: AiModelEntity[]): { status: HopeServiceStatus; detail: string | null } {
    const worker = snapshot?.sttBatch?.worker;
    if (!worker) return { status: 'NOT_CHECKED', detail: null };
    if (!worker.healthy) return { status: 'UNREACHABLE', detail: `No batch worker has reported in the last ${STT_BATCH_WORKER_TTL_SECONDS} s.` };
    return this.readyOrDegraded(snapshot as InferenceReadinessSnapshot, models);
  }

  private status(
    snapshot: InferenceReadinessSnapshot | null,
    entry: ReadinessServiceEntry | undefined,
    models: AiModelEntity[],
  ): { status: HopeServiceStatus; detail: string | null } {
    if (!snapshot || !entry || !entry.lastSeenAt) return { status: 'NOT_CHECKED', detail: null };
    if (!entry.healthy) return { status: 'UNREACHABLE', detail: 'Not answering.' };

    return this.readyOrDegraded(snapshot, models);
  }

  /** A live service/worker is DEGRADED when a model it serves is not ready (TASK-1173 OD-1), else HEALTHY. */
  private readyOrDegraded(snapshot: InferenceReadinessSnapshot, models: AiModelEntity[]): { status: HopeServiceStatus; detail: string | null } {
    const notReady = models.filter((m) => NOT_READY.has(snapshot.models[m.id]?.readiness ?? '')).length;
    if (notReady > 0) return { status: 'DEGRADED', detail: `${notReady} of ${models.length} models it serves are not ready.` };
    return { status: 'HEALTHY', detail: null };
  }
}
