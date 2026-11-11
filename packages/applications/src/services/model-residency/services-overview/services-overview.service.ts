import { ForbiddenException, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ResourceType, SYSTEM_TENANT_ID } from '@arcaai/domains';
import { ClsService } from 'nestjs-cls';
import { BaseService } from '../../../common/base.service';
import { warnAndFallback } from '../../../common/swallow-policy';
import { isSuperAdmin } from '../../../common/tenant-guards';
import type { IActiveUserContext } from '../../../interfaces';
import type { HopeServiceResponse, HopeServicesResponse, HopeServiceStatus } from '../../ai-readiness/dto/hope-services.response';
import { IHopeServicesService } from '../../ai-readiness/IHopeServicesService';
import { IInferenceReadinessService } from '../../ai-readiness/IInferenceReadinessService';
import type { InferenceReadinessSnapshot, ModelReadiness, ReadinessEngineEntry } from '../../ai-readiness/inference-readiness.types';
import { IPrometheusQueryService, type PrometheusSample } from '../../platform-metrics/prometheus-query.service';
import {
  VLLM_PLACEMENT_STATUS_KEY,
  type VllmPlacementConfig,
  type VllmPlacementRequestRecord,
} from '../../settings-registry/descriptors/vllm-placement.descriptors';
import { EffectiveSettingsService } from '../../settings-registry/effective-settings.service';
import { IVllmAutoscaleService, type VllmAutoscaleView } from '../autoscale/IVllmAutoscaleService';
import type { ModelResidencyViewResponse } from '../dto/model-residency.responses';
import type { VllmPoolResidencyResponse, VllmResidencyViewResponse } from '../dto/vllm-residency.dto';
import { IModelResidencyService } from '../IModelResidencyService';
import { IVllmResidencyService } from '../IVllmResidencyService';
import { VllmFleetReader } from '../vllm-fleet.reader';
import type {
  ModelResidencyServiceLoad,
  ModelResidencyServiceModel,
  ModelResidencyServiceReplicas,
  ModelResidencyServiceResources,
  ModelResidencyServiceRow,
  ModelResidencyServicesResponse,
  ServiceOverviewHealth,
  ServiceOverviewModelState,
} from './dto/services-overview.dto';
import type { IModelResidencyServicesOverviewService } from './IModelResidencyServicesOverviewService';

const MiB = 1024 * 1024;

/**
 * Load and replica PromQL, per SERVICE (static Service scrapes; `job` names the service). vLLM series
 * carry the per-card instance (`hope-vllm-<pool>-gpu<N>`) in `service`, summed per pool here.
 * Replicas and CPU requests are kube-state-metrics' per Deployment.
 */
export const SERVICES_OVERVIEW_PROMQL = {
  vllmRps: 'sum by (service) (rate(vllm:request_success_total{service=~"hope-vllm-.*"}[5m]))',
  reqPerMin: 'sum by (job) (rate(model_inference_latency_seconds_count[5m])) * 60',
  sttSessions: 'sum(stt_streaming_sessions_active)',
  workerJobs: 'sum(stt_worker_jobs_in_progress)',
  replicasReady: 'max by (deployment) (kube_deployment_status_replicas_available{deployment=~"hope-.*"})',
  replicasDesired: 'max by (deployment) (kube_deployment_spec_replicas{deployment=~"hope-.*"})',
  cpuRequests: 'sum by (pod) (kube_pod_container_resource_requests{resource="cpu",pod=~"hope-.*"})',
} as const;

type HopeServiceKey = 'tts' | 'stt' | 'stt-worker' | 'nlp' | 'guardrail' | 'text' | 'harness';
type ResidencyName = 'stt' | 'stt-worker' | 'nlp' | 'tts' | 'lm-studio';

interface ServiceSpec {
  key: HopeServiceKey;
  kind: 'model-server' | 'service';
  name: string;
  deployment: string;
  /** Where health comes from: `GET admin/ai-services/hope-services`, or the readiness snapshot's heartbeat entry. */
  health: 'hope-services' | 'snapshot';
  /** The residency view's service name, when the service reports to the residency controller (models, staleness). */
  residency: ResidencyName | null;
  load: { kind: 'reqPerMin'; job: string } | { kind: 'sttSessions' } | { kind: 'workerJobs' };
  /** Model rows from the residency view, or the service's catalogue rows (hope-services) with their readiness. */
  models: 'residency' | 'catalogue' | 'none';
  usesKinds: string[];
  controls: { attach: boolean; load: boolean };
}

/** Row order and names as C-2 (tts is a model server, OD-9). */
const SERVICES: ServiceSpec[] = [
  {
    key: 'tts',
    kind: 'model-server',
    name: 'Text-to-speech',
    deployment: 'hope-tts',
    health: 'hope-services',
    residency: 'tts',
    load: { kind: 'reqPerMin', job: 'tts' },
    models: 'residency',
    usesKinds: [],
    controls: { attach: true, load: true },
  },
  {
    key: 'stt',
    kind: 'service',
    name: 'Speech-to-text',
    deployment: 'hope-stt',
    health: 'hope-services',
    residency: 'stt',
    load: { kind: 'sttSessions' },
    models: 'none',
    usesKinds: ['asr'],
    controls: { attach: false, load: false },
  },
  {
    key: 'stt-worker',
    kind: 'service',
    name: 'STT worker',
    deployment: 'hope-stt-worker',
    health: 'hope-services',
    residency: 'stt-worker',
    load: { kind: 'workerJobs' },
    models: 'none',
    usesKinds: ['asr'],
    controls: { attach: false, load: false },
  },
  {
    key: 'nlp',
    kind: 'service',
    name: 'NLP',
    deployment: 'hope-nlp',
    health: 'hope-services',
    residency: 'nlp',
    load: { kind: 'reqPerMin', job: 'nlp' },
    models: 'residency',
    usesKinds: [],
    controls: { attach: true, load: false },
  },
  {
    key: 'guardrail',
    kind: 'service',
    name: 'Guardrail',
    deployment: 'hope-guardrail',
    health: 'hope-services',
    residency: null,
    load: { kind: 'reqPerMin', job: 'guardrail' },
    models: 'catalogue',
    usesKinds: [],
    controls: { attach: false, load: false },
  },
  {
    key: 'text',
    kind: 'service',
    name: 'Text',
    deployment: 'hope-text',
    health: 'snapshot',
    residency: null,
    load: { kind: 'reqPerMin', job: 'text' },
    models: 'none',
    usesKinds: [],
    controls: { attach: false, load: false },
  },
  {
    key: 'harness',
    kind: 'service',
    name: 'Harness',
    deployment: 'hope-harness',
    health: 'snapshot',
    residency: null,
    load: { kind: 'reqPerMin', job: 'harness' },
    models: 'none',
    usesKinds: [],
    controls: { attach: false, load: false },
  },
];

const ENGINE_SERVERS = [
  {
    provider: 'lm-studio',
    prefix: 'lmstudio',
    label: 'LM Studio',
    residency: 'lm-studio' as const,
    deployment: 'hope-lmstudio',
    job: 'lmstudio-residency',
  },
  { provider: 'ollama', prefix: 'ollama', label: 'Ollama', residency: null, deployment: null, job: null },
] as const;

const HOPE_HEALTH: Record<HopeServiceStatus, ServiceOverviewHealth> = {
  HEALTHY: 'healthy',
  DEGRADED: 'degraded',
  UNREACHABLE: 'unreachable',
  NOT_CHECKED: 'unknown',
};
const ENGINE_HEALTH: Record<ReadinessEngineEntry['status'], ServiceOverviewHealth> = { up: 'healthy', down: 'unreachable', unknown: 'unknown' };
const READINESS_STATE: Partial<Record<ModelReadiness, ServiceOverviewModelState>> = { ready: 'loaded', loadable: 'not_loaded' };
const IN_FLIGHT = new Set(['requested', 'committed', 'merged', 'synced']);
const NO_SCALING = { mode: 'manual' as const, enforced: false as const, recommendation: null };

const round = (n: number, digits: number) => Math.round(n * 10 ** digits) / 10 ** digits;
/** `hope-vllm-<pool>` or `hope-vllm-<pool>-gpu<N>` → `<pool>`. */
const poolOfService = (service: string | undefined) => /^hope-vllm-(.+?)(?:-gpu\d+)?$/.exec(service ?? '')?.[1] ?? null;
/** A Deployment's pod is `<deployment>-<replicaset hash>-<suffix>`. */
const deploymentOfPod = (pod: string | undefined) => (pod ?? '').replace(/-[^-]+-[^-]+$/, '');
const cardIndex = (device: string) => (/^gpu(\d+)$/.exec(device) ? Number(device.slice(3)) : null);
/** `lab.lmstudio.internal:1234` → `lab`. */
const engineSlug = (host: string | null) =>
  (host ?? '')
    .split(':')[0]
    .split('.')[0]
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '') || 'default';

/** One vLLM pool's per-replica model statuses → one state. */
function poolModelState(statuses: string[]): ServiceOverviewModelState {
  if (statuses.length === 0) return 'unknown';
  if (statuses.some((s) => s === 'loading' || s === 'reloading')) return 'loading';
  if (statuses.some((s) => s === 'unloading')) return 'unloading';
  if (statuses.some((s) => s === 'loaded')) return 'loaded';
  return 'not_loaded';
}

interface Reads {
  observedAt: string;
  vllm: VllmResidencyViewResponse | null;
  placement: VllmPlacementConfig;
  placementStatus: VllmPlacementRequestRecord | null;
  residency: ModelResidencyViewResponse | null;
  hope: HopeServicesResponse | null;
  snapshot: InferenceReadinessSnapshot | null;
  autoscale: VllmAutoscaleView[];
  prom: Record<keyof typeof SERVICES_OVERVIEW_PROMQL, PrometheusSample[]>;
}

/**
 * TASK-1178 C-2 — the Services tab: one row per built-in inference service, composed from reads that
 * already exist (vLLM fleet view + placement, the residency view, `hope-services` health, the readiness
 * snapshot, the C-4 autoscale views) plus per-service load from Prometheus. Every source degrades on
 * its own: a failing read leaves its fields unknown and never fails the response.
 * PLATFORM ADMIN ONLY (SUPER_ADMIN, tenant-less), checked first — the residency gate.
 */
@Injectable()
export class ModelResidencyServicesOverviewService extends BaseService implements IModelResidencyServicesOverviewService {
  private readonly logger = new Logger(ModelResidencyServicesOverviewService.name);

  constructor(
    @Inject(IVllmResidencyService) private readonly vllm: IVllmResidencyService,
    private readonly fleet: VllmFleetReader,
    @Inject(IModelResidencyService) private readonly residency: IModelResidencyService,
    @Inject(IHopeServicesService) private readonly hopeServices: IHopeServicesService,
    @Inject(IInferenceReadinessService) private readonly readiness: IInferenceReadinessService,
    @Inject(IPrometheusQueryService) private readonly prometheus: IPrometheusQueryService,
    private readonly effectiveSettings: EffectiveSettingsService,
    eventEmitter: EventEmitter2,
    clsService: ClsService<IActiveUserContext>,
    @Optional() @Inject(IVllmAutoscaleService) private readonly autoscale?: IVllmAutoscaleService,
  ) {
    super(eventEmitter, clsService, ResourceType.ModelResidencyPolicy);
  }

  async getOverview(): Promise<ModelResidencyServicesResponse> {
    this.assertPlatformAdmin();
    const reads = await this.read();
    return {
      observedAt: reads.observedAt,
      data: [...this.vllmRows(reads), ...this.engineRows(reads), ...SERVICES.map((spec) => this.serviceRow(spec, reads))],
    };
  }

  // ── reads (independent, concurrent, each degrading on its own) ──

  private async read(): Promise<Reads> {
    const observedAt = new Date(Math.floor(Date.now() / 1000) * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const soft = <T>(value: T, message: string) => warnAndFallback(value, { logger: this.logger, message });
    const promKeys = Object.keys(SERVICES_OVERVIEW_PROMQL) as Array<keyof typeof SERVICES_OVERVIEW_PROMQL>;
    const [vllm, placement, placementStatus, residency, hope, snapshot, autoscale, ...samples] = await Promise.all([
      this.vllm.getView().catch(soft(null, 'services overview: vLLM view failed')),
      this.fleet.readPlacement().catch(soft({} as VllmPlacementConfig, 'services overview: vLLM placement read failed')),
      this.effectiveSettings
        .resolveEffective(VLLM_PLACEMENT_STATUS_KEY, { tenantId: SYSTEM_TENANT_ID })
        .then((r) => (r?.value as VllmPlacementRequestRecord | undefined) ?? null)
        .catch(soft(null, 'services overview: placement status read failed')),
      this.residency.getView().catch(soft(null, 'services overview: residency view failed')),
      this.hopeServices.get().catch(soft(null, 'services overview: hope-services read failed')),
      this.readiness.getSnapshot().catch(soft(null, 'services overview: readiness snapshot read failed')),
      // A failing autoscale read leaves every recommendation null; it never fails this read.
      this.autoscale
        ? this.autoscale.listViews().catch(soft([] as VllmAutoscaleView[], 'services overview: autoscale views failed'))
        : Promise.resolve([]),
      ...promKeys.map((k) =>
        this.prometheus.instantVector(SERVICES_OVERVIEW_PROMQL[k]).catch(soft([] as PrometheusSample[], `services overview: ${k} failed`)),
      ),
    ]);
    const prom = Object.fromEntries(promKeys.map((k, i) => [k, samples[i]])) as Reads['prom'];
    return { observedAt, vllm, placement: placement ?? {}, placementStatus, residency, hope, snapshot, autoscale: autoscale ?? [], prom };
  }

  // ── vLLM pools ──

  private vllmRows(r: Reads): ModelResidencyServiceRow[] {
    const live = r.vllm && r.vllm.heartbeat === 'live' ? r.vllm : null;
    const pools = r.vllm ? r.vllm.pools.map((p) => p.pool) : Object.keys(r.placement);
    const rps = new Map<string, number>();
    for (const s of r.prom.vllmRps) {
      const pool = poolOfService(s.metric.service);
      if (pool) rps.set(pool, (rps.get(pool) ?? 0) + s.value);
    }
    return [...new Set(pools)].sort().map((pool) => {
      const view = live?.pools.find((p) => p.pool === pool) ?? null;
      const budgetGiB = view?.vramBudgetGiB ?? r.vllm?.pools.find((p) => p.pool === pool)?.vramBudgetGiB ?? null;
      const instances = (r.placement[pool]?.instances ?? []).filter((i) => i.replicas > 0);
      const cards = instances.map((i) => ({ index: i.gpu, reservedMiB: budgetGiB === null ? null : budgetGiB * 1024 * i.replicas }));
      const reserved = cards.map((c) => c.reservedMiB).filter((v): v is number => v !== null);
      const desired = instances.reduce((sum, i) => sum + i.replicas, 0);
      const ready = view ? view.replicas.filter((x) => x.loading.length === 0 && x.reloading.length === 0).length : null;
      const autoscale = r.autoscale.find((v) => v.pool === pool && v.policy);
      const load = rps.get(pool);
      return {
        key: `vllm:${pool}`,
        kind: 'model-server',
        name: `vLLM · ${pool}`,
        health: this.vllmHealth(view, ready, desired, r.placementStatus, pool),
        lastReportAt: view ? r.observedAt : null,
        replicas: view && ready !== null ? { ready, desired } : null,
        resources: { cards, vramReservedMiB: reserved.length > 0 ? reserved.reduce((a, b) => a + b, 0) : null, cpuCores: null },
        models: view ? view.models.map((m) => ({ modelKey: m.modelRef, state: poolModelState(m.replicas.map((x) => x.status)) })) : [],
        uses: [],
        load: load === undefined ? null : { value: round(load, 2), unit: 'req/s', limit: null },
        scaling: autoscale ? { mode: autoscale.policy!.mode, enforced: false, recommendation: { ...autoscale.recommendation } } : { ...NO_SCALING },
        controls: { placement: true, attach: true, load: true },
      };
    });
  }

  private vllmHealth(
    view: VllmPoolResidencyResponse | null,
    ready: number | null,
    desired: number,
    status: VllmPlacementRequestRecord | null,
    pool: string,
  ): ServiceOverviewHealth {
    if (!view || ready === null) return 'unknown';
    if (desired === 0) return view.replicas.length > 0 ? 'healthy' : 'unknown';
    if (ready >= desired) return 'healthy';
    const warming = view.replicas.some((x) => x.loading.length > 0 || x.reloading.length > 0);
    const placing = status !== null && IN_FLIGHT.has(status.status) && (!status.placement || pool in status.placement);
    if (warming || placing) return 'starting';
    return ready > 0 ? 'degraded' : 'unreachable';
  }

  // ── LM Studio / Ollama (the readiness sweep's engines) ──

  private engineRows(r: Reads): ModelResidencyServiceRow[] {
    const stale = new Set(r.residency?.freshness.staleServices ?? []);
    return ENGINE_SERVERS.flatMap((server) => {
      const engines = (r.snapshot?.engines ?? []).filter((e) => e.provider === server.provider);
      return engines.map((engine, i): ModelResidencyServiceRow => {
        const slug = engineSlug(engine.baseUrlHost);
        // The residency agent reports ONE LM Studio; its models belong to the first LM Studio engine.
        const residencyModels = server.residency && i === 0 ? this.residencyModels(r, server.residency) : null;
        const catalogueModels = Object.values(r.snapshot?.models ?? {})
          .filter((m) => m.provider === server.provider)
          .map((m) => ({ modelKey: m.slug, state: READINESS_STATE[m.readiness] ?? 'unknown' }));
        let health = ENGINE_HEALTH[engine.status] ?? 'unknown';
        if (server.residency && stale.has(server.residency) && (health === 'healthy' || health === 'degraded')) health = 'stale';
        const replicas = server.deployment ? this.replicas(r, server.deployment) : null;
        const load = server.job ? this.reqPerMin(r, server.job) : null;
        return {
          key: `${server.prefix}:${slug}`,
          kind: 'model-server',
          name: `${server.label} (${slug})`,
          health: this.starting(health, replicas),
          lastReportAt: r.snapshot?.checkedAt ?? null,
          replicas,
          resources: residencyModels ? residencyModels.resources : { cards: [], vramReservedMiB: null, cpuCores: null },
          models: residencyModels ? residencyModels.models : catalogueModels,
          uses: [],
          load,
          scaling: { ...NO_SCALING },
          controls: { placement: false, attach: true, load: true },
        };
      });
    });
  }

  // ── the HOPE services (tts is a model server) ──

  private serviceRow(spec: ServiceSpec, r: Reads): ModelResidencyServiceRow {
    let health: ServiceOverviewHealth;
    let lastReportAt: string | null;
    let hopeEntry: HopeServiceResponse | undefined;
    if (spec.health === 'hope-services') {
      hopeEntry = r.hope?.services.find((s) => s.id === spec.key);
      health = hopeEntry ? HOPE_HEALTH[hopeEntry.status] : 'unknown';
      lastReportAt = hopeEntry?.checkedAt ?? null;
    } else {
      const entry = r.snapshot?.services.find((s) => s.key === spec.key);
      health = !entry || !entry.lastSeenAt ? 'unknown' : entry.healthy ? 'healthy' : 'unreachable';
      lastReportAt = entry?.lastSeenAt ?? null;
    }
    if (spec.residency && r.residency?.freshness.staleServices.includes(spec.residency) && (health === 'healthy' || health === 'degraded')) {
      health = 'stale';
    }
    const replicas = this.replicas(r, spec.deployment);
    const fromResidency = spec.models === 'residency' && spec.residency ? this.residencyModels(r, spec.residency) : null;
    const models: ModelResidencyServiceModel[] =
      spec.models === 'residency'
        ? (fromResidency?.models ?? [])
        : spec.models === 'catalogue'
          ? (hopeEntry?.models ?? []).map((m) => ({
              modelKey: m.slug,
              state: READINESS_STATE[r.snapshot?.models[m.id]?.readiness ?? 'unknown'] ?? 'unknown',
            }))
          : [];
    const uses =
      spec.usesKinds.length > 0
        ? (r.vllm?.pools ?? [])
            .filter((p) => p.acceptedKinds.some((k) => spec.usesKinds.includes(k)))
            .map((p) => `vllm:${p.pool}`)
            .sort()
        : [];
    return {
      key: spec.key,
      kind: spec.kind,
      name: spec.name,
      health: this.starting(health, replicas),
      lastReportAt,
      replicas,
      resources: { ...(fromResidency?.resources ?? { cards: [], vramReservedMiB: null }), cpuCores: this.cpuCores(r, spec.deployment) },
      models,
      uses,
      load: this.serviceLoad(spec, r),
      scaling: { ...NO_SCALING },
      controls: { placement: false, ...spec.controls },
    };
  }

  // ── shared helpers ──

  /** A service's resident models and the cards they sit on (bytes are MEASURED; `null` when none is known). */
  private residencyModels(r: Reads, service: ResidencyName): { models: ModelResidencyServiceModel[]; resources: ModelResidencyServiceResources } {
    const entries = (r.residency?.models ?? []).filter((m) => m.service === service);
    const models = new Map<string, ServiceOverviewModelState>();
    for (const m of entries) if (models.get(m.modelRef) !== 'loaded') models.set(m.modelRef, m.state);
    const cards = [...new Set(entries.map((m) => cardIndex(m.device)).filter((i): i is number => i !== null))].sort((a, b) => a - b);
    const bytes = entries.filter((m) => cardIndex(m.device) !== null && m.bytes !== null).map((m) => m.bytes as number);
    return {
      models: [...models].map(([modelKey, state]) => ({ modelKey, state })),
      resources: {
        cards: cards.map((index) => ({ index, reservedMiB: null })),
        vramReservedMiB: bytes.length > 0 ? Math.round(bytes.reduce((a, b) => a + b, 0) / MiB) : null,
        cpuCores: null,
      },
    };
  }

  private replicas(r: Reads, deployment: string): ModelResidencyServiceReplicas | null {
    const ready = r.prom.replicasReady.find((s) => s.metric.deployment === deployment)?.value;
    const desired = r.prom.replicasDesired.find((s) => s.metric.deployment === deployment)?.value;
    return ready === undefined || desired === undefined ? null : { ready, desired };
  }

  private cpuCores(r: Reads, deployment: string): number | null {
    const pods = r.prom.cpuRequests.filter((s) => deploymentOfPod(s.metric.pod) === deployment);
    return pods.length > 0
      ? round(
          pods.reduce((a, s) => a + s.value, 0),
          2,
        )
      : null;
  }

  /** 'starting' while fewer replicas are ready than desired on an otherwise healthy service. */
  private starting(health: ServiceOverviewHealth, replicas: ModelResidencyServiceReplicas | null): ServiceOverviewHealth {
    return health === 'healthy' && replicas && replicas.ready < replicas.desired ? 'starting' : health;
  }

  private reqPerMin(r: Reads, job: string): ModelResidencyServiceLoad | null {
    const value = r.prom.reqPerMin.find((s) => s.metric.job === job)?.value;
    return value === undefined ? null : { value: round(value, 1), unit: 'req/min', limit: null };
  }

  private serviceLoad(spec: ServiceSpec, r: Reads): ModelResidencyServiceLoad | null {
    if (spec.load.kind === 'reqPerMin') return this.reqPerMin(r, spec.load.job);
    const sample = spec.load.kind === 'sttSessions' ? r.prom.sttSessions[0] : r.prom.workerJobs[0];
    return sample ? { value: Math.round(sample.value), unit: spec.load.kind === 'sttSessions' ? 'sessions' : 'jobs', limit: null } : null;
  }

  /** Row-independent, so it runs first: residency is platform administration (SUPER_ADMIN, tenant-less). */
  private assertPlatformAdmin(): void {
    if (!isSuperAdmin(this.requestUser)) throw new ForbiddenException('Only platform administrators may read the inference services overview.');
    if (this.tenantId) throw new ForbiddenException('The services overview is platform-wide; clear the working tenant to read it.');
  }
}
