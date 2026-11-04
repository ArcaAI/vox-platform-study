import { BadRequestException, Injectable } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { ArgumentInvalidException } from '@arcaai/exceptions';
import { AiInferenceAttemptEntity, AiInferenceAttemptFactory, AiInferenceAttemptRepository } from '@arcaai/domains';

import { buildCursorFindAllProps, clampCursorLimit, decodeCursor, toCursorPage } from '../../common/cursorPagination';
import { AiInferenceAttemptDtoMapper } from './ai-inference-attempt.dto.mapper';
import {
  AiInferenceAttemptPageResponse,
  InferenceAttemptItemRequest,
  ListInferenceAttemptsQuery,
  RecordInferenceAttemptsResponse,
} from './dto/inference-attempt.dto';
import { IAiInferenceAttemptService } from './IAiInferenceAttemptService';
import { INFERENCE_ATTEMPT_FIELDS, INFERENCE_ATTEMPT_MAX_BATCH, INFERENCE_COMPUTE_UNAVAILABLE } from './inference-attempt.constants';

const KNOWN_FIELDS: ReadonlySet<string> = new Set(INFERENCE_ATTEMPT_FIELDS);

const COMPUTE_FIGURES = [
  ['cpuSeconds', 'cpuSource'],
  ['gpuSeconds', 'gpuSource'],
  ['memoryMb', 'memorySource'],
] as const;

const toBigInt = (value: number | null | undefined): bigint | null => (value === null || value === undefined ? null : BigInt(value));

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
  constructor(private readonly repository: AiInferenceAttemptRepository) {}

  async recordBatch(tenantId: string, items: readonly unknown[]): Promise<RecordInferenceAttemptsResponse> {
    if (!tenantId?.trim()) {
      throw new ArgumentInvalidException('An inference attempt always belongs to a tenant.');
    }
    if (items.length > INFERENCE_ATTEMPT_MAX_BATCH) {
      throw new ArgumentInvalidException(`An inference attempt batch holds at most ${INFERENCE_ATTEMPT_MAX_BATCH} rows.`);
    }
    const entities = items.map((raw, index) => this.toEntity(tenantId, raw, index));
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

  private toEntity(tenantId: string, raw: unknown, index: number): AiInferenceAttemptEntity {
    const item = this.validated(raw, index);
    return AiInferenceAttemptFactory.CreateAiInferenceAttempt({
      ...item,
      tenantId,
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
