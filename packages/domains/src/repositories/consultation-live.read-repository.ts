import { Injectable } from '@nestjs/common';

import { CoreUnitOfWorkService } from '../common/unitsOfWork/core';
import { ContextItemType, ResourceStatusType } from '../enums';

/**
 * One active session as the live monitor reads it: state and names, never clinical content. `metadata`
 * holds client-supplied keys beside the governing-run marker, so it stays inside the service.
 */
export interface LiveConsultationRow {
  id: string;
  patientId: string;
  doctorId: string;
  departmentId: string | null;
  status: string;
  processing: string;
  processingReason: string | null;
  currentEncounterSeq: number;
  version: number;
  createdAt: Date;
  updatedAt: Date;
  lastActivityAt: Date;
  metadata: unknown;
  Doctor: { id: string; username: string; UserProfile?: { firstName?: string | null; lastName?: string | null } | null } | null;
  Department: { id: string; code?: string | null; name?: string | null } | null;
}

/** One lifecycle move that may have changed a consultation's status, from its audit row. */
export interface LiveStatusMove {
  consultationId: string;
  status: string;
  at: Date;
}

/** Lifecycle events that report a status without moving it. */
const NON_STATUS_EVENTS = ['processing_changed', 'transcript_final'];

/**
 * The reads behind `GET admin/consultations/live`. Each per-session read is one batched query over
 * the page's ids, and each names the tenant on top of the tenant-scoped client.
 */
@Injectable()
export class ConsultationLiveReadRepository {
  constructor(private readonly unitOfWorkService: CoreUnitOfWorkService) {}

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the database service is indexed by model name
  private get db(): Record<string, any> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the database service is indexed by model name
    return this.unitOfWorkService.getDatabaseService() as Record<string, any>;
  }

  private activeWhere(tenantId: string, statuses: readonly string[]) {
    return { tenantId, status: { in: statuses }, resourceStatus: ResourceStatusType.ENABLED };
  }

  async listActive(tenantId: string, statuses: readonly string[], take: number): Promise<LiveConsultationRow[]> {
    return this.db['consultation'].findMany({
      where: this.activeWhere(tenantId, statuses),
      select: {
        id: true,
        patientId: true,
        doctorId: true,
        departmentId: true,
        status: true,
        processing: true,
        processingReason: true,
        currentEncounterSeq: true,
        version: true,
        createdAt: true,
        updatedAt: true,
        lastActivityAt: true,
        metadata: true,
        Doctor: { select: { id: true, username: true, UserProfile: { select: { firstName: true, lastName: true } } } },
        Department: { select: { id: true, code: true, name: true } },
      },
      orderBy: [{ lastActivityAt: 'desc' }, { id: 'desc' }],
      take,
    });
  }

  async countActive(tenantId: string, statuses: readonly string[]): Promise<number> {
    return this.db['consultation'].count({ where: this.activeWhere(tenantId, statuses) });
  }

  /** When the newest finalized segment of each consultation was stored. A consultation with none is absent. */
  async lastSegmentTimes(tenantId: string, consultationIds: string[]): Promise<Map<string, Date>> {
    const groups: Array<{ consultationId: string; _max: { createdAt: Date | null } }> = await this.db['contextItem'].groupBy({
      by: ['consultationId'],
      where: {
        tenantId,
        consultationId: { in: consultationIds },
        type: ContextItemType.TRANSCRIPT_SEGMENT,
        resourceStatus: ResourceStatusType.ENABLED,
      },
      _max: { createdAt: true },
    });
    return new Map(groups.flatMap((group) => (group._max.createdAt ? [[group.consultationId, group._max.createdAt] as const] : [])));
  }

  async encounterCounts(tenantId: string, consultationIds: string[]): Promise<Map<string, number>> {
    const groups: Array<{ consultationId: string; _count: { _all: number } }> = await this.db['consultationEncounter'].groupBy({
      by: ['consultationId'],
      where: { tenantId, consultationId: { in: consultationIds } },
      _count: { _all: true },
    });
    return new Map(groups.map((group) => [group.consultationId, group._count._all]));
  }

  /**
   * The batch's lifecycle moves, newest first, at most `perConsultation` per id on average. The audit
   * row is the only durable record of when a status was entered: the consultation row keeps no such
   * time, and a change of that would need a migration.
   */
  async statusMoves(tenantId: string, consultationIds: string[], perConsultation: number): Promise<LiveStatusMove[]> {
    const rows: Array<{ resourceId: string; createdAt: Date; data: { status?: unknown } | null }> = await this.db['auditLog'].findMany({
      where: {
        tenantId,
        resourceType: 'Consultation',
        resourceId: { in: consultationIds },
        AND: [
          { data: { path: ['action'], equals: 'lifecycle' } },
          ...NON_STATUS_EVENTS.map((event) => ({ NOT: { data: { path: ['event'], equals: event } } })),
        ],
      },
      select: { resourceId: true, createdAt: true, data: true },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: consultationIds.length * perConsultation,
    });
    return rows.flatMap((row) =>
      typeof row.data?.status === 'string' ? [{ consultationId: row.resourceId, status: row.data.status, at: row.createdAt }] : [],
    );
  }
}
