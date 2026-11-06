import { ConflictException, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  ConsultationEntity,
  ConsultationRepository,
  ContextItemRepository,
  ContextItemType,
  DepartmentRepository,
  ResourceStatusType,
} from '@arcaai/domains';
import { IRedisCacheService } from '../../baseServices/redis';
import { assertStatusContentWritable } from '../lifecycle/lifecycle-errors';
import { walkCascade } from '../../settings-registry/scope-cascade';
import { TenantSettingsService } from '../../settings-registry/tenant-settings.service';
import {
  CONSULTATION_SUMMARY_TRIGGER_DEFAULT,
  CONSULTATION_SUMMARY_TRIGGER_KEY,
  isConsultationSummaryTriggerMode,
  type ConsultationSummaryTriggerMode,
} from '../../settings-registry/descriptors/consultation-summary-trigger.descriptors';
import {
  CONSULTATION_NO_ENCOUNTER_INPUT,
  CONSULTATION_NOT_STOPPED,
  MANUAL_REQUEST_TRIGGER,
  SUMMARY_RELEASE_METADATA_KEY,
  SUMMARY_RELEASE_TTL_SECONDS,
  SUMMARY_REQUEST_LIVE_CAPTURE_STATUSES,
  SUMMARY_REQUEST_METADATA_KEY,
  departmentSummaryTrigger,
  readSummaryRelease,
  readSummaryTriggerStamp,
  releaseMatches,
  summaryReleaseKey,
  type ISummaryTriggerService,
  type ResolvedSummaryTrigger,
  type SummaryRelease,
  type SummaryTriggerSubject,
} from './summary-trigger';

const NOT_STOPPED_MESSAGE = 'The note is generated on request once the recording is stopped. Stop the recording, then request the note.';
// An OPEN consultation cannot be stopped (OPEN → STOPPED is illegal): the way forward is start → stop.
const NOT_STARTED_MESSAGE =
  'Capture was never started on this consultation, so there is nothing to stop yet. Start it (POST :id/start; no audio session is needed for a text-only note), ' +
  'add the encounter text with POST :id/context (type TRANSCRIPT, kindKey transcript, content), stop it (POST :id/stop), then request the note.';

const NO_ENCOUNTER_INPUT_MESSAGE =
  'There is nothing to write a note from for the current encounter: no transcript, work note, case note or attachment. ' +
  'Add the encounter text with POST :id/context (type TRANSCRIPT, kindKey transcript, content), or record it, then request the note.';

/**
 * TASK-1101 — `consultation.summaryTrigger`: department (`Department.summaryTrigger`, null = no
 * opinion) → tenant registry row → SYSTEM row → descriptor default (`manual`, OD-1).
 *
 * The registry has no department scope (OD-2a), so the department tier is read here, through the
 * tenant-scoped `DepartmentRepository`, and a department of ANOTHER tenant is no opinion. Never the
 * Global tenant: the tenant lane is `TenantSettingsService`, whose only widening is SYSTEM.
 *
 * Release store (OD-3a): a summary request on a manual consultation releases its held governed run
 * for one transcript state. Redis is the live copy (read on every handoff poll); the consultation's
 * `metadata.summaryRelease` is the durable copy a Redis outage falls back to. Both are best-effort:
 * an unwritten release leaves the run held until its 2 h ceiling, after which the request's
 * supersede path writes the note (AC-8).
 */
@Injectable()
export class SummaryTriggerService implements ISummaryTriggerService {
  private readonly logger = new Logger(SummaryTriggerService.name);

  constructor(
    private readonly departmentRepository: DepartmentRepository,
    private readonly tenantSettings: TenantSettingsService,
    private readonly consultationRepository: ConsultationRepository,
    @Optional() @Inject(IRedisCacheService) private readonly redis?: Pick<IRedisCacheService, 'get' | 'setex'>,
    @Optional() private readonly contextItems?: ContextItemRepository,
  ) {}

  async resolve(input: { tenantId: string; departmentId?: string | null }): Promise<ResolvedSummaryTrigger> {
    const department = input.departmentId ? await this.departmentRepository.findByIdOrNull(input.departmentId) : null;
    const departmentMode = department && department.tenantId === input.tenantId ? departmentSummaryTrigger(department.summaryTrigger) : null;
    const walked = walkCascade<'department', ConsultationSummaryTriggerMode | null>([{ source: 'department', value: departmentMode }], null);
    if (walked.source === 'department' && walked.value) return { mode: walked.value, source: 'department' };

    const tenant = this.tenantSettings.resolve<unknown>(CONSULTATION_SUMMARY_TRIGGER_KEY, input.tenantId);
    // `open-to-default`: a stored value outside the vocabulary serves the platform code default.
    if (!isConsultationSummaryTriggerMode(tenant.value)) return { mode: CONSULTATION_SUMMARY_TRIGGER_DEFAULT, source: 'code-default' };
    return { mode: tenant.value, source: tenant.source };
  }

  async effectiveFor(consultation: SummaryTriggerSubject): Promise<ResolvedSummaryTrigger> {
    return (
      readSummaryTriggerStamp(consultation.metadata) ??
      this.resolve({ tenantId: consultation.tenantId, departmentId: consultation.departmentId ?? null })
    );
  }

  async isManual(consultation: SummaryTriggerSubject): Promise<boolean> {
    return (await this.effectiveFor(consultation)).mode === 'manual';
  }

  async assertRequestable(
    consultation: SummaryTriggerSubject & { status: unknown; id?: string; currentEncounterSeq?: number | null; processing?: unknown },
  ): Promise<void> {
    const status = String(consultation.status);
    // BUG-009 OD-B — a locked note is never replaced, so a job here would only be thrown away.
    assertStatusContentWritable(status);
    if (SUMMARY_REQUEST_LIVE_CAPTURE_STATUSES.has(status)) {
      if (!(await this.isManual(consultation))) return;
      throw new ConflictException({
        code: CONSULTATION_NOT_STOPPED,
        message: status === 'OPEN' ? NOT_STARTED_MESSAGE : NOT_STOPPED_MESSAGE,
        status,
      });
    }
    // An unwired repository or a subject without an id is never a reason to block a clinician.
    if (status !== 'STOPPED' || !consultation.id || !this.contextItems) return;
    // A stop still finalizing its transcript has persisted nothing yet: the note request is recorded and
    // runs on the state the final writes, so an empty count here is not "no input".
    if (consultation.processing === 'FINALIZING_TRANSCRIPT') return;
    if (!(await this.isManual(consultation))) return;
    if ((await this.countEncounterInput(consultation.id, consultation.currentEncounterSeq)) > 0) return;
    throw new ConflictException({ code: CONSULTATION_NO_ENCOUNTER_INPUT, message: NO_ENCOUNTER_INPUT_MESSAGE, status });
  }

  /**
   * What a note can be written from for the current encounter: its transcript segments, the TRANSCRIPT
   * item, work and case notes, attachments. One `count`, so no body is read or decrypted. An item
   * without an encounter stamp (a legacy TRANSCRIPT item, or a segment of encounter 1) counts for the
   * current one: this refusal must never fire on input it cannot place.
   */
  private async countEncounterInput(consultationId: string, encounterSeq: number | null | undefined): Promise<number> {
    const scoped = (types: ContextItemType[], unstampedCounts: boolean) => ({
      type: { in: types },
      ...(typeof encounterSeq === 'number' ? { OR: [{ encounterSeq }, ...(unstampedCounts ? [{ encounterSeq: null }] : [])] } : {}),
    });
    return this.contextItems!.count({
      where: {
        consultationId,
        resourceStatus: ResourceStatusType.ENABLED,
        OR: [
          scoped([ContextItemType.TRANSCRIPT_SEGMENT], encounterSeq === 1),
          scoped([ContextItemType.TRANSCRIPT, ContextItemType.WORKNOTE, ContextItemType.CASE_NOTE, ContextItemType.ATTACHMENT], true),
        ],
      } as never,
    });
  }

  async release(consultationId: string, input: { stateKey: string; runId?: string }): Promise<void> {
    const release: SummaryRelease = {
      trigger: MANUAL_REQUEST_TRIGGER,
      stateKey: input.stateKey,
      ...(input.runId ? { runId: input.runId } : {}),
      releasedAt: new Date().toISOString(),
    };
    try {
      await this.redis?.setex(summaryReleaseKey(consultationId), SUMMARY_RELEASE_TTL_SECONDS, JSON.stringify(release));
    } catch (error) {
      this.logger.warn({
        message: 'Summary release could not be written to Redis — the durable copy is the only one',
        consultationId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    await this.mergeMetadata(consultationId, SUMMARY_RELEASE_METADATA_KEY, release);
  }

  async isReleased(consultation: { id: string; metadata?: unknown }, input: { stateKey: string; runId?: string }): Promise<boolean> {
    let live: SummaryRelease | null = null;
    try {
      const raw = await this.redis?.get(summaryReleaseKey(consultation.id));
      live = raw ? readSummaryRelease(JSON.parse(raw)) : null;
    } catch {
      live = null; // swallow-ok: the durable copy below answers instead
    }
    if (releaseMatches(live, input)) return true;
    const durable = readSummaryRelease((consultation.metadata as Record<string, unknown> | null | undefined)?.[SUMMARY_RELEASE_METADATA_KEY]);
    return releaseMatches(durable, input);
  }

  async recordManualRequest(consultationId: string, input: { jobId?: string }): Promise<void> {
    await this.mergeMetadata(consultationId, SUMMARY_REQUEST_METADATA_KEY, {
      trigger: MANUAL_REQUEST_TRIGGER,
      ...(input.jobId ? { jobId: input.jobId } : {}),
      requestedAt: new Date().toISOString(),
    });
  }

  /** One namespaced key on `metadata` (OCC write; one re-read on a concurrent write). Best-effort. */
  private async mergeMetadata(consultationId: string, key: string, value: object): Promise<void> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const consultation = await this.consultationRepository.findByIdOrNull(consultationId);
        if (!consultation) return;
        const current = (consultation.metadata as Record<string, unknown> | null | undefined) ?? {};
        consultation.metadata = { ...current, [key]: value } as ConsultationEntity['metadata'];
        await this.consultationRepository.updateWithVersion(consultationId, consultation, consultation.version);
        return;
      } catch (error) {
        if (attempt === 1) {
          this.logger.warn({
            message: 'Summary trigger record could not be written on the consultation (best-effort)',
            consultationId,
            key,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }
  }
}
