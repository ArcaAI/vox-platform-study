import { BadRequestException, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { ArgumentInvalidException } from '@arcaai/exceptions';
import { AiDeploymentKind, AiInferenceAttemptEntity, AiInferenceAttemptFactory, AiInferenceAttemptRepository, AiUsageUnit } from '@arcaai/domains';

import { buildCursorFindAllProps, clampCursorLimit, decodeCursor, toCursorPage } from '../../common/cursorPagination';
import { ENGINE_SERVED_PROVIDERS } from '../ai-provider-connection/constants';
import { IComputeDeviceResolver } from '../usageLedger/compute-device.resolver';
import { buildComputeUnit } from '../usageLedger/compute-units';
import type { ComputeDevice } from '../usageLedger/usage-attributes';
import { AiInferenceAttemptDtoMapper } from './ai-inference-attempt.dto.mapper';
import {
  AiInferenceAttemptPageResponse,
  InferenceAttemptItemRequest,
  ListInferenceAttemptsQuery,
  RecordInferenceAttemptsResponse,
} from './dto/inference-attempt.dto';
import { IAiInferenceAttemptService } from './IAiInferenceAttemptService';
import {
  INFERENCE_ATTEMPT_FIELDS,
  INFERENCE_ATTEMPT_MAX_BATCH,
  INFERENCE_ATTEMPT_METADATA_FIELDS,
  INFERENCE_COMPUTE_APPORTIONED,
  INFERENCE_COMPUTE_UNAVAILABLE,
} from './inference-attempt.constants';

const KNOWN_FIELDS: ReadonlySet<string> = new Set([...INFERENCE_ATTEMPT_FIELDS, ...INFERENCE_ATTEMPT_METADATA_FIELDS]);

const COMPUTE_FIGURES = [
  ['cpuSeconds', 'cpuSource'],
  ['gpuSeconds', 'gpuSource'],
  ['memoryMb', 'memorySource'],
] as const;

const toBigInt = (value: number | null | undefined): bigint | null => (value === null || value === undefined ? null : BigInt(value));

const isUnavailable = (source: string | null | undefined): boolean => !source || source === INFERENCE_COMPUTE_UNAVAILABLE;

/**
 * OD-13: a row the gateway may label, because it knows the hardware. Only the platform's own engines,
 * on the platform's funding: never a tenant's endpoint or a cloud vendor. Funding alone cannot say
 * that, since a keyless tenant endpoint sends no credential entry and arrives reading `platform`, so
 * the provider decides too (`openai-compatible` is never engine-served). A figure the service reported
 * itself, on either device, leaves the row alone: stamping the other device would count one call twice.
 */
const isUnlabelledPlatformEngine = (item: InferenceAttemptItemRequest): boolean =>
  item.fundingTier === 'platform' && item.locality === 'local' && ENGINE_SERVED_PROVIDERS.has(item.provider) && isUnavailable(item.cpuSource) && isUnavailable(item.gpuSource);

/** The occupancy as seconds on `device`, by the ledger's own rules. Empty when there is nothing to say. */
function apportioned(item: InferenceAttemptItemRequest, device: ComputeDevice | null | undefined): Partial<InferenceAttemptItemRequest> {
  const unit = device ? buildComputeUnit(AiDeploymentKind.SELF_HOSTED, { device, totalMs: item.totalMs }) : null;
  if (!unit) return {};
  const seconds = Number(unit.quantity);
  return unit.unit === AiUsageUnit.GPU_SECOND
    ? { gpuSeconds: seconds, gpuSource: INFERENCE_COMPUTE_APPORTIONED }
    : { cpuSeconds: seconds, cpuSource: INFERENCE_COMPUTE_APPORTIONED };
}

/**
 * The durable record of every attempt against an inference service (TASK-1150 C-6), for audit and
 * analysis. The usage ledger stays the only source of cost (AC-32); nothing here touches it.
 *
 * Append-only, the `AiUsageEvent` posture, so this deliberately does not extend `BaseService`: no
 * sys-event per attempt (the volume would flood the audit trail), and the model has no
 * `ResourceType`. Rows leave only through `AiInferenceAttemptRetentionService`.
 */
@Injectable()
export class AiInferenceAttemptService implements IAiInferenceAttemptService {
  private readonly logger = new Logger(AiInferenceAttemptService.name);

  constructor(
    private readonly repository: AiInferenceAttemptRepository,
    // Optional and trailing, as elsewhere on this path: with no resolver a row stays `unavailable`.
    @Optional() @Inject(IComputeDeviceResolver) private readonly devices?: IComputeDeviceResolver,
  ) {}

  async recordBatch(tenantId: string, items: readonly unknown[]): Promise<RecordInferenceAttemptsResponse> {
    if (!tenantId?.trim()) {
      throw new ArgumentInvalidException('An inference attempt always belongs to a tenant.');
    }
    if (items.length > INFERENCE_ATTEMPT_MAX_BATCH) {
      throw new ArgumentInvalidException(`An inference attempt batch holds at most ${INFERENCE_ATTEMPT_MAX_BATCH} rows.`);
    }
    const rows = items.map((raw, index) => this.validated(raw, index));
    const devices = await this.devicesOf(tenantId, rows);
    const entities = rows.map((row) => this.toEntity(tenantId, isUnlabelledPlatformEngine(row) ? { ...row, ...apportioned(row, devices.get(row.provider)) } : row));
    const { inserted, duplicates } = await this.repository.appendMany(entities);
    return { received: items.length, inserted, duplicates };
  }

  async list(tenantId: string, query: Omit<ListInferenceAttemptsQuery, 'tenantId'>): Promise<AiInferenceAttemptPageResponse> {
    const cursor = query.cursor ? decodeCursor(query.cursor) : null;
    if (query.cursor && (!cursor || Number.isNaN(new Date(cursor.k).getTime()))) {
      throw new BadRequestException('Invalid inference attempt cursor');
    }
    const limit = clampCursorLimit(query.limit);
    const rows = await this.repository.findAll(
      buildCursorFindAllProps(cursor, limit, { where: this.whereOf(tenantId, query) as never, sortKey: 'startedAt', direction: 'desc' }),
    );
    const page = toCursorPage(rows, limit, (row) => row.startedAt.toISOString());
    return { ...page, data: page.data.map((row) => AiInferenceAttemptDtoMapper.toResponse(row)) };
  }

  private whereOf(tenantId: string, query: Omit<ListInferenceAttemptsQuery, 'tenantId'>): Record<string, unknown> {
    const from = query.from ? new Date(query.from) : undefined;
    const to = query.to ? new Date(query.to) : undefined;
    if (from && to && from >= to) {
      throw new BadRequestException('`from` must be before `to`');
    }
    const where: Record<string, unknown> = { tenantId };
    if (from || to) where.startedAt = { ...(from ? { gte: from } : {}), ...(to ? { lt: to } : {}) };
    if (query.service) where.service = query.service;
    if (query.status) where.status = query.status;
    if (query.connectionId) where.connectionId = query.connectionId;
    if (query.requestId) where.requestId = query.requestId;
    return where;
  }

  /**
   * One resolver call per distinct provider in the batch. Today that is a settings cache read with no
   * I/O (`TenantSettingsService.resolve`); the bound holds if the backing store changes. A label never
   * costs a row, so a failed read means no device, and the row stays `unavailable`.
   */
  private async devicesOf(tenantId: string, rows: readonly InferenceAttemptItemRequest[]): Promise<Map<string, ComputeDevice | null>> {
    const providers = [...new Set(rows.filter(isUnlabelledPlatformEngine).map((row) => row.provider))];
    const devices = this.devices;
    if (!devices) return new Map();
    return new Map(
      await Promise.all(
        providers.map(async (provider): Promise<[string, ComputeDevice | null]> => {
          try {
            return [provider, await devices.resolve(tenantId, provider)];
          } catch (error) {
            this.logger.warn({ event: 'inference_attempt.device_unresolved', tenantId, provider, error: error instanceof Error ? error.name : 'unknown' });
            return [provider, null];
          }
        }),
      ),
    );
  }

  private toEntity(tenantId: string, row: InferenceAttemptItemRequest): AiInferenceAttemptEntity {
    const { usageEstimated, ...item } = row;
    return AiInferenceAttemptFactory.CreateAiInferenceAttempt({
      ...item,
      tenantId,
      metaData: usageEstimated === true ? { usageEstimated: true } : undefined,
      startedAt: new Date(item.startedAt),
      requestBytes: toBigInt(item.requestBytes),
      responseBytes: toBigInt(item.responseBytes),
      cpuSource: item.cpuSource ?? INFERENCE_COMPUTE_UNAVAILABLE,
      gpuSource: item.gpuSource ?? INFERENCE_COMPUTE_UNAVAILABLE,
      memorySource: item.memorySource ?? INFERENCE_COMPUTE_UNAVAILABLE,
    });
  }

  /** Field names only in every message: a refused value may be exactly what must not be logged. */
  private validated(raw: unknown, index: number): InferenceAttemptItemRequest {
    if (typeof raw !== 'object' || raw === null) {
      throw new ArgumentInvalidException(`Inference attempt ${index} is not an object.`);
    }
    const item = plainToInstance(InferenceAttemptItemRequest, raw);
    const errors = validateSync(item, { whitelist: true, forbidNonWhitelisted: true, forbidUnknownValues: true });
    if (errors.length > 0) {
      const fields = new Set(errors.map((error) => (KNOWN_FIELDS.has(error.property) ? error.property : 'unknown field')));
      throw new ArgumentInvalidException(`Inference attempt ${index} is invalid: ${[...fields].join(', ')}.`);
    }
    for (const [figure, source] of COMPUTE_FIGURES) {
      if (item[figure] === null || item[figure] === undefined) continue;
      if (!item[source] || item[source] === INFERENCE_COMPUTE_UNAVAILABLE) {
        throw new ArgumentInvalidException(`Inference attempt ${index} is invalid: ${figure} needs a ${source} that names where it came from.`);
      }
    }
    return item;
  }
}
