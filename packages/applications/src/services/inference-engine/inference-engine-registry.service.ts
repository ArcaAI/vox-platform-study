import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  AiProviderConnectionRepository,
  CoreDatabaseService,
  InferenceEngineEntity,
  InferenceEngineFactory,
  InferenceEngineRepository,
  ResourceType,
  SYSTEM_TENANT_ID,
  SysEventType,
} from '@arcaai/domains';
import { OptimisticConcurrencyException } from '@arcaai/exceptions';
import { ClsService } from 'nestjs-cls';
import { BaseService } from '../../common/base.service';
import { isSuperAdmin } from '../../common/tenant-guards';
import type { IActiveUserContext } from '../../interfaces';
import { TENANT_SELF_HOST_PROVIDER_ID, type ProviderService } from '../ai-provider-connection/constants';
import type { UpsertAiProviderConnectionRequest } from '../ai-provider-connection/dto';
import { IProviderConnectionService } from '../ai-provider-connection/IProviderConnectionService';
import type { InferenceEngineResponse, RegisterInferenceEngineRequest, UpdateInferenceEngineRequest } from './dto/inference-engine.dto';
import type { IInferenceEngineAdminService, IInferenceEngineRegistry } from './IInferenceEngineRegistry';
import { InferenceEngineDtoMapper } from './inference-engine.dto.mapper';
import {
  DEFAULT_PROVIDER_TYPE_BY_ENGINE_TYPE,
  INFERENCE_ENGINE_ERROR_CODES,
  INFERENCE_ENGINE_STATUS,
  isSystemSelfHostedInferenceConnection,
  type EngineServingState,
  type InferenceEngineType,
} from './inference-engine.constants';

type Lane = CoreDatabaseService['baseClient'];
type ConnectionCreatePort = Pick<IProviderConnectionService, 'upsertRow'>;

/**
 * TASK-1188 C-1 (P2-OD-1) — the SYSTEM engine registry: the read contract the eligibility lane
 * consumes (`IInferenceEngineRegistry`) and the platform-admin write surface behind
 * `admin/inference-engines` (`IInferenceEngineAdminService`).
 *
 * PRIVILEGE. Every admin method is SUPER_ADMIN only, and any other caller gets **404**: the registry
 * is platform infrastructure a tenant has no row in and no reason to be told about (the posture
 * `isVisibleToTier` gives platform-only connections). The gate is row-independent, so it runs first.
 *
 * PERSISTENCE. Engines are SYSTEM rows, so every read and write goes through the unscoped base
 * client with an explicit `tenantId = SYSTEM` filter (in the repository), independent of whichever
 * working tenant the platform admin has selected.
 *
 * ONE TRANSACTION. `register` creates the connection through the connection plane's OWN create path
 * (`upsertRow` with `If-Match: 0`, handed this transaction as its lane), so the TASK-1166 rules —
 * provider type, endpoint egress, vendor-host acknowledgement, auth mode, sibling slug — hold for an
 * engine connection exactly as for one created from the providers screen. `retire` sets RETIRED and
 * disables the owned connection on one lane.
 */
@Injectable()
export class InferenceEngineRegistryService extends BaseService implements IInferenceEngineRegistry, IInferenceEngineAdminService {
  constructor(
    private readonly engineRepository: InferenceEngineRepository,
    private readonly connectionRepository: AiProviderConnectionRepository,
    @Inject(IProviderConnectionService) private readonly providerConnections: ConnectionCreatePort,
    @Inject('CORE_DATABASE_SERVICE') private readonly databaseService: CoreDatabaseService,
    protected override readonly eventEmitter: EventEmitter2,
    protected override readonly clsService: ClsService<IActiveUserContext>,
  ) {
    super(eventEmitter, clsService, ResourceType.InferenceEngine);
  }

  // ── IInferenceEngineRegistry (read contract, no gate) ────────────────────────

  async listRegistered(): Promise<InferenceEngineResponse[]> {
    const rows = await this.engineRepository.findAllEngines({ excludeStatuses: [INFERENCE_ENGINE_STATUS.RETIRED] }, this.lane);
    return rows.map((row) => InferenceEngineDtoMapper.toResponse(row));
  }

  async servingStateFor(connectionId: string): Promise<EngineServingState> {
    const connection = await this.connectionRepository.findLiveById(connectionId, this.lane);
    if (!connection || !isSystemSelfHostedInferenceConnection(connection)) return 'NOT_AN_ENGINE';
    const engine = await this.engineRepository.findByConnectionId(connectionId, this.lane);
    if (!engine || engine.status === INFERENCE_ENGINE_STATUS.RETIRED) return 'NOT_REGISTERED';
    if (engine.status === INFERENCE_ENGINE_STATUS.REGISTERED || engine.status === INFERENCE_ENGINE_STATUS.HEALTHY) return 'SERVING';
    // DEGRADED, and any status this build does not know, is not a serving engine.
    return 'UNHEALTHY';
  }

  // ── IInferenceEngineAdminService (SUPER_ADMIN, 404 otherwise) ────────────────

  async list(options: { includeRetired?: boolean } = {}): Promise<InferenceEngineResponse[]> {
    this.assertPlatformAdmin();
    const excludeStatuses = options.includeRetired ? [] : [INFERENCE_ENGINE_STATUS.RETIRED];
    const rows = await this.engineRepository.findAllEngines({ excludeStatuses }, this.lane);
    return rows.map((row) => InferenceEngineDtoMapper.toResponse(row));
  }

  async get(id: string): Promise<InferenceEngineResponse> {
    this.assertPlatformAdmin();
    return InferenceEngineDtoMapper.toResponse(await this.findOrThrow(id));
  }

  async register(request: RegisterInferenceEngineRequest): Promise<InferenceEngineResponse> {
    this.assertPlatformAdmin();
    const linking = Boolean(request.connectionId);
    if (linking === Boolean(request.connection)) {
      throw new BadRequestException({
        code: INFERENCE_ENGINE_ERROR_CODES.CONNECTION_REQUIRED,
        message:
          'Send exactly one of `connectionId` (link an existing platform self-hosted connection) or `connection` (create one with the engine).',
      });
    }
    if (await this.engineRepository.findBySlug(request.slug, this.lane)) {
      throw new ConflictException({
        code: INFERENCE_ENGINE_ERROR_CODES.SLUG_TAKEN,
        message: `An engine named '${request.slug}' is already registered.`,
        slug: request.slug,
      });
    }
    if (linking) await this.assertLinkable(request.connectionId!, request.servedTasks);
    else this.assertConnectionServiceServed(request.connection!.service, request.servedTasks);

    // TASK-1188 Phase 2 follow-up — the connection's sys-events wait here until the transaction
    // commits; a rollback throws past the flush below, so a registration that never landed announces nothing.
    const afterCommit: Array<() => void> = [];
    const saved = await this.lane.$transaction(async (client) => {
      const tx = client as unknown as Lane;
      const connectionId = linking ? request.connectionId! : await this.createConnection(request, tx, afterCommit);
      const entity = InferenceEngineFactory.CreateInferenceEngine({
        tenantId: SYSTEM_TENANT_ID,
        slug: request.slug,
        name: request.name ?? null,
        engineType: request.engineType,
        servedTasks: [...request.servedTasks],
        acceptedFormats: [...request.acceptedFormats],
        mode: request.mode,
        healthProbe: request.healthProbe ? { path: request.healthProbe.path, expectStatus: request.healthProbe.expectStatus } : null,
        connectionId,
        createdBy: this.requestUserId ?? undefined,
      });
      entity.validate();
      return this.engineRepository.create(entity, tx);
    });
    for (const emit of afterCommit) emit();

    this.broadcastSysEvent(SysEventType.ResourceCreated, {
      resourceId: saved.id,
      createdAt: saved.createdAt,
      data: {
        slug: saved.slug,
        engineType: saved.engineType,
        mode: saved.mode,
        servedTasks: saved.servedTasks,
        acceptedFormats: saved.acceptedFormats,
        connectionId: saved.connectionId,
        connectionCreated: !linking,
        action: 'engine-registered',
      },
    });
    return InferenceEngineDtoMapper.toResponse(saved);
  }

  async update(id: string, request: UpdateInferenceEngineRequest, expectedVersion?: number): Promise<InferenceEngineResponse> {
    this.assertPlatformAdmin();
    const entity = await this.findOrThrow(id);
    if (entity.status === INFERENCE_ENGINE_STATUS.RETIRED) {
      throw new ConflictException({
        code: INFERENCE_ENGINE_ERROR_CODES.RETIRED,
        message: `Engine '${entity.slug}' is retired and cannot be edited.`,
        slug: entity.slug,
      });
    }
    const ev = expectedVersion ?? request.expectedVersion;
    if (ev === undefined || ev !== entity.version) {
      // Fast-fail BEFORE any write; `updateWithVersion` stays the atomic backstop for races.
      throw new OptimisticConcurrencyException('InferenceEngine', entity.id, { expectedVersion: ev, currentVersion: entity.version });
    }

    const changes: Record<string, unknown> = {};
    if (request.name !== undefined) changes.name = request.name;
    if (request.servedTasks !== undefined) changes.servedTasks = [...request.servedTasks];
    if (request.acceptedFormats !== undefined) changes.acceptedFormats = [...request.acceptedFormats];
    if (request.healthProbe !== undefined) {
      changes.healthProbe = request.healthProbe === null ? null : { path: request.healthProbe.path, expectStatus: request.healthProbe.expectStatus };
    }
    await this.updateEntity(entity, changes);
    if (!entity.hasChanges) {
      throw new BadRequestException({
        code: INFERENCE_ENGINE_ERROR_CODES.NO_CHANGES,
        message: 'Nothing to change: send name, servedTasks, acceptedFormats or healthProbe.',
      });
    }

    const previousVersion = entity.version;
    const updated = await this.engineRepository.updateWithVersion(entity.id, entity, ev, this.lane);
    this.broadcastSysEvent(SysEventType.ResourceUpdated, {
      resourceId: updated.id,
      data: { slug: updated.slug, previousVersion, newVersion: updated.version, fields: Object.keys(changes), action: 'engine-updated' },
    });
    return InferenceEngineDtoMapper.toResponse(updated);
  }

  async retire(id: string): Promise<InferenceEngineResponse> {
    this.assertPlatformAdmin();
    const entity = await this.findOrThrow(id);
    if (entity.status === INFERENCE_ENGINE_STATUS.RETIRED) return InferenceEngineDtoMapper.toResponse(entity);
    const connection = await this.connectionRepository.findLiveById(entity.connectionId, this.lane);

    const previousStatus = entity.status;
    const previousVersion = entity.version;
    const { saved, connectionDisabled } = await this.lane.$transaction(async (client) => {
      const tx = client as unknown as Lane;
      await this.updateEntity(entity, { status: INFERENCE_ENGINE_STATUS.RETIRED, statusChangedAt: new Date() });
      const retired = await this.engineRepository.updateWithVersion(entity.id, entity, previousVersion, tx);
      let disabled = false;
      if (connection && connection.enabled) {
        const connectionVersion = connection.version;
        await this.updateEntity(connection, { enabled: false });
        await this.connectionRepository.updateWithVersion(connection.id, connection, connectionVersion, tx);
        disabled = true;
      }
      return { saved: retired, connectionDisabled: disabled };
    });

    this.broadcastSysEvent(SysEventType.ResourceUpdated, {
      resourceId: saved.id,
      data: { slug: saved.slug, previousStatus, status: saved.status, previousVersion, newVersion: saved.version, action: 'engine-retired' },
    });
    if (connectionDisabled && connection) {
      this.broadcastSysEvent(SysEventType.ResourceUpdated, {
        resourceType: ResourceType.AiProviderConnection,
        resourceId: connection.id,
        data: {
          service: connection.service,
          provider: connection.provider,
          slug: connection.slug,
          tenantId: SYSTEM_TENANT_ID,
          enabled: false,
          engineId: saved.id,
          action: 'connection-disabled-by-engine-retire',
        },
      });
    }
    return InferenceEngineDtoMapper.toResponse(saved);
  }

  // ── Internals ────────────────────────────────────────────────────────────────

  private get lane(): Lane {
    return this.databaseService.baseClient;
  }

  private assertPlatformAdmin(): void {
    if (!isSuperAdmin(this.requestUser)) throw new NotFoundException('Not found.');
  }

  private async findOrThrow(id: string): Promise<InferenceEngineEntity> {
    const entity = await this.engineRepository.findLiveById(id, this.lane);
    if (!entity) throw new NotFoundException({ code: INFERENCE_ENGINE_ERROR_CODES.NOT_FOUND, message: `No inference engine '${id}'.` });
    return entity;
  }

  private async assertLinkable(connectionId: string, servedTasks: readonly string[]): Promise<void> {
    const row = await this.connectionRepository.findLiveById(connectionId, this.lane);
    if (!row) {
      throw new NotFoundException({
        code: INFERENCE_ENGINE_ERROR_CODES.CONNECTION_NOT_FOUND,
        message: `No provider connection '${connectionId}'.`,
        connectionId,
      });
    }
    if (!isSystemSelfHostedInferenceConnection(row)) {
      throw new BadRequestException({
        code: INFERENCE_ENGINE_ERROR_CODES.CONNECTION_NOT_SELF_HOSTED,
        message: 'An engine owns a platform self-hosted connection (llm, stt or tts). Cloud vendors and tenant connections are not engines.',
        connectionId,
      });
    }
    this.assertConnectionServiceServed(row.service, servedTasks);
    if (await this.engineRepository.findByConnectionId(connectionId, this.lane)) {
      throw new ConflictException({
        code: INFERENCE_ENGINE_ERROR_CODES.CONNECTION_TAKEN,
        message: `Connection '${row.slug}' is already owned by another engine.`,
        connectionId,
      });
    }
  }

  private assertConnectionServiceServed(service: string, servedTasks: readonly string[]): void {
    if (servedTasks.includes(service)) return;
    throw new BadRequestException({
      code: INFERENCE_ENGINE_ERROR_CODES.CONNECTION_MISMATCH,
      message: `The engine's connection serves '${service}', which is not among its servedTasks (${servedTasks.join(', ')}).`,
      service,
    });
  }

  /** The connection plane's own create path, on this transaction's lane (TASK-1166 validation, OD-7 source of truth). */
  private async createConnection(request: RegisterInferenceEngineRequest, tx: Lane, afterCommit: Array<() => void>): Promise<string> {
    const spec = request.connection!;
    const dto: UpsertAiProviderConnectionRequest = {
      provider: TENANT_SELF_HOST_PROVIDER_ID,
      providerType: spec.providerType ?? DEFAULT_PROVIDER_TYPE_BY_ENGINE_TYPE[request.engineType as InferenceEngineType],
      baseUrl: spec.baseUrl,
      enabled: spec.enabled ?? true,
      ...(spec.name !== undefined || request.name !== undefined ? { name: spec.name ?? request.name } : {}),
      ...(spec.apiKey !== undefined ? { apiKey: spec.apiKey } : {}),
      ...(spec.extraJson !== undefined ? { extraJson: spec.extraJson } : {}),
      ...(spec.timeoutS !== undefined ? { timeoutS: spec.timeoutS } : {}),
      ...(spec.maxConcurrent !== undefined ? { maxConcurrent: spec.maxConcurrent } : {}),
    } as UpsertAiProviderConnectionRequest;
    const created = await this.providerConnections.upsertRow(
      spec.service as ProviderService,
      spec.slug ?? request.slug,
      dto,
      SYSTEM_TENANT_ID,
      0,
      tx,
      afterCommit,
    );
    return created.id;
  }
}
