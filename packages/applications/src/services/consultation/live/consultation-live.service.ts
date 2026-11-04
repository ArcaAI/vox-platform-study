import { BadRequestException, Inject, Injectable, Logger, Optional, type MessageEvent } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ClsService } from 'nestjs-cls';
import type { Observable } from 'rxjs';
import { ConsultationLiveReadRepository, ResourceType, SysEventType, type LiveConsultationRow, type LiveStatusMove } from '@arcaai/domains';
import {
  CONSULTATION_LIVE_STATUSES,
  CONSULTATION_LIVE_TENANT_REQUIRED_CODE,
  type ConsultationLiveList,
  type ConsultationLiveSession,
} from '@arcaai/types';
import { BaseService } from '../../../common';
import { IActiveUserContext } from '../../../interfaces';
import {
  CONSULTATION_APPOINTMENT_DAY_TIME_ZONE_DEFAULT,
  CONSULTATION_APPOINTMENT_DAY_TIME_ZONE_KEY,
  isValidTimeZone,
} from '../../settings-registry/descriptors/consultation-appointment-day.descriptors';
import { CONSULTATION_LIVE_SILENT_AFTER_KEY, resolveSilentAfterMs } from '../../settings-registry/descriptors/consultation-live.descriptors';
import { EffectiveSettingsService } from '../../settings-registry/effective-settings.service';
import { CONSULTATION_AUTO_CLOSE_SETTING_KEY, computeAutoCloseAt, readAutoClosePolicy, type AutoClosePolicy } from '../encounter/lifecycle-view';
import { governingRunOf } from '../governing-engine';
import { ConsultationLifecycleEventPublisher } from '../lifecycle/lifecycle-event.publisher';
import { ConsultationLiveAccessService } from './consultation-live-access.service';

/** Most sessions one list answers. Past it the answer says `truncated`. */
export const CONSULTATION_LIVE_LIST_MAX = 500;
/** Lifecycle audit rows read per listed session, on average, to find when its status began. */
const STATUS_MOVES_PER_SESSION = 20;

/** The working tenant's auto-close rule, resolved once per list. */
interface AutoCloseRule {
  policy: AutoClosePolicy | null;
  timeZone: string;
}

/** When `row` entered its status: the oldest of its newest moves still reporting that status. */
function stateSinceOf(row: LiveConsultationRow, moves: readonly LiveStatusMove[]): Date {
  let since: Date | null = null;
  for (const move of moves) {
    if (move.status !== row.status) break;
    since = move.at;
  }
  // No audit row yet: it is written through a queue, so the newest move may still be on its way.
  return since ?? (row.status === 'OPEN' ? row.createdAt : row.updatedAt);
}

function toSession(
  row: LiveConsultationRow,
  facts: { moves: readonly LiveStatusMove[]; lastSegmentAt?: Date; encounterCount?: number; autoCloseAt: Date | null },
): ConsultationLiveSession {
  const profile = row.Doctor?.UserProfile;
  return {
    id: row.id,
    patientId: row.patientId,
    doctorId: row.doctorId,
    doctor: row.Doctor
      ? { id: row.Doctor.id, username: row.Doctor.username, firstName: profile?.firstName ?? undefined, lastName: profile?.lastName ?? undefined }
      : null,
    departmentId: row.departmentId,
    department: row.Department ? { id: row.Department.id, code: row.Department.code ?? undefined, name: row.Department.name ?? undefined } : null,
    status: row.status as ConsultationLiveSession['status'],
    processing: row.processing as ConsultationLiveSession['processing'],
    processingReason: row.processingReason,
    encounterCount: facts.encounterCount ?? 0,
    currentEncounterSeq: row.currentEncounterSeq,
    version: row.version,
    stateSince: stateSinceOf(row, facts.moves).toISOString(),
    lastSegmentAt: facts.lastSegmentAt?.toISOString() ?? null,
    governingRunStatus: governingRunOf(row.metadata)?.status ?? null,
    autoCloseAt: facts.autoCloseAt?.toISOString() ?? null,
  };
}

/**
 * The live monitor: every non-terminal session of the working tenant, and its change stream. One
 * tenant at a time; read-only.
 */
@Injectable()
export class ConsultationLiveService extends BaseService {
  private readonly logger = new Logger(ConsultationLiveService.name);

  constructor(
    private readonly reads: ConsultationLiveReadRepository,
    private readonly access: ConsultationLiveAccessService,
    private readonly events: ConsultationLifecycleEventPublisher,
    protected override readonly eventEmitter: EventEmitter2,
    protected override readonly clsService: ClsService<IActiveUserContext>,
    // Unwired ⇒ the code default.
    @Optional() @Inject(EffectiveSettingsService) private readonly settings?: Pick<EffectiveSettingsService, 'resolveEffective'>,
  ) {
    super(eventEmitter, clsService, ResourceType.Consultation);
  }

  async listActive(): Promise<ConsultationLiveList> {
    const tenantId = await this.access.assertCanMonitor({
      user: this.requestUser,
      serviceAccount: (this.clsService as unknown as { get(key: string): unknown }).get('serviceAccount'),
      tenantId: this.tenantId,
    });

    // The head FIRST: a change committed after the rows were read has a greater seq and is replayed.
    const seq = await this.events.currentLiveSeq(tenantId);
    const [rows, total, silentAfterMs, autoClose] = await Promise.all([
      this.reads.listActive(tenantId, CONSULTATION_LIVE_STATUSES, CONSULTATION_LIVE_LIST_MAX),
      this.reads.countActive(tenantId, CONSULTATION_LIVE_STATUSES),
      this.silentAfterMs(tenantId),
      this.autoCloseRule(tenantId),
    ]);

    const sessions = await this.withFacts(tenantId, rows, autoClose);
    this.broadcastSysEvent(SysEventType.ResourceViewed, {
      forceAuditLog: true,
      data: { action: 'consultation_live_list_read', count: sessions.length, total },
    });
    return { sessions, total, truncated: total > sessions.length, seq, silentAfterMs };
  }

  /** The caller has passed `ConsultationLiveAccessService` before the response opened. */
  subscribe(since?: number): Observable<MessageEvent> {
    const tenantId = this.tenantId;
    if (!tenantId) {
      throw new BadRequestException({
        code: CONSULTATION_LIVE_TENANT_REQUIRED_CODE,
        message: 'Choose a working tenant to monitor its consultations.',
      });
    }
    return this.events.subscribeTenant(tenantId, since);
  }

  private async withFacts(tenantId: string, rows: LiveConsultationRow[], autoClose: AutoCloseRule): Promise<ConsultationLiveSession[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((row) => row.id);
    const [lastSegments, encounters, moves] = await Promise.all([
      this.reads.lastSegmentTimes(tenantId, ids),
      this.reads.encounterCounts(tenantId, ids),
      this.reads.statusMoves(tenantId, ids, STATUS_MOVES_PER_SESSION),
    ]);
    const movesOf = new Map<string, LiveStatusMove[]>();
    for (const move of moves) {
      const list = movesOf.get(move.consultationId);
      if (list) list.push(move);
      else movesOf.set(move.consultationId, [move]);
    }
    const now = new Date();
    return rows.map((row) =>
      toSession(row, {
        moves: movesOf.get(row.id) ?? [],
        lastSegmentAt: lastSegments.get(row.id),
        encounterCount: encounters.get(row.id),
        autoCloseAt: computeAutoCloseAt(autoClose.policy, { lastActivityAt: row.lastActivityAt, now, timeZone: autoClose.timeZone }),
      }),
    );
  }

  /** The same rule the consultation list reports its deadline from. It decorates the answer and must never fail it. */
  private async autoCloseRule(tenantId: string): Promise<AutoCloseRule> {
    try {
      const [policy, timeZone] = await Promise.all([
        this.settings?.resolveEffective(CONSULTATION_AUTO_CLOSE_SETTING_KEY, { tenantId }),
        this.settings?.resolveEffective(CONSULTATION_APPOINTMENT_DAY_TIME_ZONE_KEY, { tenantId }),
      ]);
      return {
        policy: readAutoClosePolicy(policy?.value),
        timeZone: isValidTimeZone(timeZone?.value) ? timeZone.value : CONSULTATION_APPOINTMENT_DAY_TIME_ZONE_DEFAULT,
      };
    } catch (error) {
      this.logger.warn({
        message: 'Auto-close policy unresolved — sessions report no deadline',
        error: error instanceof Error ? error.message : String(error),
      });
      return { policy: null, timeZone: CONSULTATION_APPOINTMENT_DAY_TIME_ZONE_DEFAULT };
    }
  }

  private async silentAfterMs(tenantId: string): Promise<number> {
    try {
      return resolveSilentAfterMs((await this.settings?.resolveEffective(CONSULTATION_LIVE_SILENT_AFTER_KEY, { tenantId }))?.value);
    } catch (error) {
      this.logger.warn({
        message: 'Silent-session threshold unresolved — using the code default',
        error: error instanceof Error ? error.message : String(error),
      });
      return resolveSilentAfterMs(undefined);
    }
  }
}
