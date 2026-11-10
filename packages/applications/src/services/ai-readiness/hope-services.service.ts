import { Inject, Injectable } from '@nestjs/common';
import { AiModelEntity, AiModelRepository, ModelTaskType, ResourceStatusType, SYSTEM_TENANT_ID } from '@arcaai/domains';
import { IProviderConnectionService } from '../ai-provider-connection/IProviderConnectionService';
import type { ProviderService } from '../ai-provider-connection/constants';
import { HOPE_SERVICE_IDS } from './dto/hope-services.response';
import type { HopeServiceId, HopeServiceResponse, HopeServicesResponse, HopeServiceStatus } from './dto/hope-services.response';
import { IHopeServicesService } from './IHopeServicesService';
import { IInferenceReadinessService } from './IInferenceReadinessService';
import type { InferenceReadinessSnapshot, ReadinessServiceEntry } from './inference-readiness.types';

/** Heartbeat key per service. The STT worker writes none. */
const HEARTBEAT_KEY: Record<HopeServiceId, string | null> = { stt: 'stt', 'stt-worker': null, nlp: 'nlp', guardrail: 'guardrail', tts: 'tts' };

/** The connection plane a service's models are reached through, when there is one. */
const CONNECTION_SERVICE: Partial<Record<HopeServiceId, ProviderService>> = { stt: 'stt', 'stt-worker': 'stt', tts: 'tts' };

const ASR_TASKS: readonly string[] = [ModelTaskType.AUTOMATIC_SPEECH_RECOGNITION];
const TTS_TASKS: readonly string[] = [ModelTaskType.TEXT_TO_SPEECH, ModelTaskType.TEXT_TO_AUDIO];

/** Which catalogue rows a service serves. NLP is by `servedBy` (its task types are many); the rest by task type. */
const SERVES: Record<HopeServiceId, (m: AiModelEntity) => boolean> = {
  stt: (m) => ASR_TASKS.includes(m.taskType),
  'stt-worker': (m) => ASR_TASKS.includes(m.taskType),
  tts: (m) => TTS_TASKS.includes(m.taskType),
  guardrail: (m) => m.taskType === ModelTaskType.GUARDRAIL,
  nlp: (m) => m.servedBy === 'nlp' && m.taskType !== ModelTaskType.GUARDRAIL,
};

const NOT_READY = new Set(['engine_down', 'weights_missing']);

/**
 * HopeServicesService — TASK-1168 OD-4. Reads NOTHING live: status is the stored
 * readiness snapshot, models are the SYSTEM catalogue (one read), connections are
 * one list per connection plane. Version is always `null` today: the snapshot's
 * heartbeat carries none (OD-7).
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
    const { status, detail } = this.status(id, snapshot, entry, models);

    const via =
      planeConnections.find((c) => models.some((m) => m.sourceConnectionId === c.id)) ??
      planeConnections.find((c) => models.some((m) => m.provider === c.provider));

    return {
      id,
      status,
      detail,
      version: null,
      checkedAt: status === 'NOT_CHECKED' ? null : (snapshot?.checkedAt ?? null),
      models: models.map((m) => ({ id: m.id, slug: m.slug, name: m.name ?? null })),
      reachedThrough: via ? { connectionId: via.id, slug: via.slug, name: via.name ?? via.slug } : null,
      queue: id === 'stt-worker' ? { name: 'stt-batch', depth: null, oldestAgeMs: null } : null,
    };
  }

  private status(
    id: HopeServiceId,
    snapshot: InferenceReadinessSnapshot | null,
    entry: ReadinessServiceEntry | undefined,
    models: AiModelEntity[],
  ): { status: HopeServiceStatus; detail: string | null } {
    if (id === 'stt-worker') return { status: 'NOT_CHECKED', detail: 'The STT worker writes no heartbeat, so it is not observed.' };
    if (!snapshot || !entry || !entry.lastSeenAt) return { status: 'NOT_CHECKED', detail: null };
    if (!entry.healthy) return { status: 'UNREACHABLE', detail: `No healthy heartbeat since ${entry.lastSeenAt}.` };

    const notReady = models.filter((m) => NOT_READY.has(snapshot.models[m.id]?.readiness ?? '')).length;
    if (notReady > 0) return { status: 'DEGRADED', detail: `${notReady} of ${models.length} models it serves are not ready.` };
    return { status: 'HEALTHY', detail: null };
  }
}
