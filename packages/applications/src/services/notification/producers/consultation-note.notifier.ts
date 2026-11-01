// TASK-1104 AC-5 / AC-6 / AC-7 — "Case note ready" (and "could not be generated") for the clinician.
//
// Listens to the in-process `LifecycleChanged` bus (the exemplar is `encounter-refinalize.service.ts`'s
// `onLifecycleChanged`) and acts ONLY on `processing_changed`:
//
//   - `isNoteReady` (packages/types consultation-lifecycle.ts) ⇒ NOTE_READY. One definition across the
//     SDKs (OD-6): AWAITING_REVIEW counts, a guardrail hold does not, and a transcript-only stop
//     (`STOPPED + IDLE + TRANSCRIPT_READY`, TASK-1101) does not.
//   - `processing = FAILED` ⇒ NOTE_FAILED. A later NOTE_READY for the same consultation + encounter marks
//     the unread failure read (`metaData.supersededBy`).
//
// Addressed to `consultation.doctorId`. Idempotent on the lifecycle EVENT (`dedupeKey`: version + seq +
// at), so a re-delivered event writes nothing; a regenerate is a new publish and a new row (intended).
//
// BEST-EFFORT, always: the switch (`notifications.consultationNote.enabled`) off ⇒ nothing; any failure
// is logged as `notification.producer_failed` (error NAME only — a message can carry a value) and
// swallowed, never rethrown into the lifecycle emitter.
//
// Tenancy: the event's tenant is pinned in a worker CLS session; the consultation and the schema version
// are read and checked against it — nothing ever widens to another tenant or to SYSTEM (a context schema
// is CONTENT, rule 00).
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { ClsService } from 'nestjs-cls';
import { isNoteReady, type LifecycleEvent } from '@arcaai/types';
import {
  ConsultationContextSchemaVersionRepository,
  ConsultationRepository,
  ContextItemRepository,
  NOTIFICATION_SUBJECT_CONSULTATION,
  NotificationCategory,
} from '@arcaai/domains';
import { createWorkerSession } from '../../../common';
import { IActiveUserContext } from '../../../interfaces';
import { SecretsService } from '../../baseServices/_meta/secrets';
import { openBindingsFromDefinition } from '../../consultation-context-schema/context-schema-definition';
import { contextItemDecryptor } from '../../consultation/context/client-clinical-context';
import { ConsultationPipelineEvent, type LifecycleChangedPayload } from '../../consultation/events/consultation.events';
import {
  NOTIFICATIONS_CONSULTATION_NOTE_ENABLED_KEY,
  resolveConsultationNoteNotificationsEnabled,
} from '../../settings-registry/descriptors/notifications.descriptors';
import { TenantSettingsService } from '../../settings-registry/tenant-settings.service';
import { INotificationInboxService } from '../INotificationInboxService';
import { NOTIFICATION_PATIENT_DISPLAY_NAME_MAX } from '../notification-inbox.dto.mapper';

type NoteCategory = NotificationCategory.NOTE_READY | NotificationCategory.NOTE_FAILED;

/** The note outcome a lifecycle event announces, or `null` when it announces none. */
export function noteNotificationCategoryOf(event: LifecycleEvent): NoteCategory | null {
  if (event.type !== 'processing_changed') return null;
  if (isNoteReady(event)) return NotificationCategory.NOTE_READY;
  if (event.processing === 'FAILED') return NotificationCategory.NOTE_FAILED;
  return null;
}

/**
 * `note:<consultationId>:v<version>:s<seq>:<at>:<category>` — unique per owner (the L1 constraint).
 *
 * Keyed on the lifecycle EVENT, not on the consultation version alone: `setProcessing` does not bump
 * `_version`, so a regenerate (IDLE+NOTE_READY → SUMMARIZING → IDLE+NOTE_READY) announces the same
 * version twice. Each publish stamps its own `at` (and `seq`, when Redis is up), and a re-delivery of
 * the same event carries both unchanged — so a redelivery dedupes and every new note write is a row.
 * `at` alone separates writes when `seq` is 0 (Redis down) or restarted (30-day silence).
 */
export function noteNotificationDedupeKey(
  consultationId: string,
  event: Pick<LifecycleEvent, 'version' | 'seq' | 'at'>,
  category: NoteCategory,
): string {
  return `note:${consultationId}:v${event.version}:s${event.seq}:${event.at}:${category}`;
}

interface NoteSubject {
  id: string;
  tenantId: string;
  doctorId: string;
  patientId: string;
  currentEncounterSeq?: number | null;
}

@Injectable()
export class ConsultationNoteNotifier {
  private readonly logger = new Logger(ConsultationNoteNotifier.name);

  constructor(
    private readonly consultationRepository: ConsultationRepository,
    private readonly contextItemRepository: ContextItemRepository,
    private readonly schemaVersionRepository: ConsultationContextSchemaVersionRepository,
    @Inject(INotificationInboxService) private readonly inbox: INotificationInboxService,
    private readonly cls: ClsService<IActiveUserContext>,
    @Optional() @Inject(TenantSettingsService) private readonly settings?: Pick<TenantSettingsService, 'resolve'>,
    // Decrypts the marked context item. Absent (env-mode dev/test), the transient plaintext is used.
    @Optional() @Inject(SecretsService) private readonly secretsService?: SecretsService,
  ) {}

  @OnEvent(ConsultationPipelineEvent.LifecycleChanged, { async: true })
  async onLifecycleChanged(payload: LifecycleChangedPayload): Promise<void> {
    const event = payload?.event;
    if (!payload?.tenantId || !event) return;
    const category = noteNotificationCategoryOf(event);
    if (!category) return;
    const tenantId = payload.tenantId;

    try {
      await this.cls.run(async () => {
        this.cls.set('tenantId', tenantId);
        // `WorkerSessionKind` is a closed set outside this lane; the note-outcome kind is the nearest fit.
        this.cls.set('user', createWorkerSession({ userId: payload.userId, tenantId, kind: 'note-written-event' }));
        try {
          await this.notify(tenantId, payload.consultationId, event, category);
        } catch (error) {
          this.logFailure(payload.consultationId, category, error);
        }
      });
    } catch (error) {
      this.logFailure(payload.consultationId, category, error);
    }
  }

  private async notify(tenantId: string, consultationId: string, event: LifecycleEvent, category: NoteCategory): Promise<void> {
    if (!this.enabledFor(tenantId)) return;

    const consultation = (await this.consultationRepository.findByIdOrNull(consultationId)) as NoteSubject | null;
    if (!consultation || consultation.tenantId !== tenantId || !consultation.doctorId) return;

    const encounterSeq = event.encounterSeq ?? consultation.currentEncounterSeq ?? null;
    const patientDisplayName = await this.patientDisplayNameOf(consultation);

    const { id } = await this.inbox.createSystem({
      tenantId,
      targetUserId: consultation.doctorId,
      category,
      dedupeKey: noteNotificationDedupeKey(consultation.id, event, category),
      subject: { type: NOTIFICATION_SUBJECT_CONSULTATION, id: consultation.id },
      data: {
        consultationId: consultation.id,
        encounterSeq,
        patientId: consultation.patientId,
        lifecycleVersion: event.version,
        processingReason: event.processingReason ?? null,
      },
      patientDisplayName,
    });

    // Run even when the row already existed: a re-delivery then finishes a supersede a crash interrupted.
    if (category === NotificationCategory.NOTE_READY && typeof encounterSeq === 'number') {
      await this.inbox.supersedeNoteFailures({
        tenantId,
        targetUserId: consultation.doctorId,
        consultationId: consultation.id,
        encounterSeq,
        supersededBy: id,
      });
    }
  }

  /** tenant → SYSTEM → code default; unresolvable ⇒ the default (`open-to-default`). */
  private enabledFor(tenantId: string): boolean {
    let value: unknown;
    try {
      value = this.settings?.resolve(NOTIFICATIONS_CONSULTATION_NOTE_ENABLED_KEY, tenantId).value;
    } catch {
      value = undefined;
    }
    return resolveConsultationNoteNotificationsEnabled(value);
  }

  /**
   * The optional patient display name: the consultation's schema VERSION (the newest context item that
   * records one) → its `patientDisplay` binding → the newest item of that kind → `payload[field]`,
   * trimmed and bounded. No marker, no item, no value, or ANY failure ⇒ `null` — never an error.
   */
  private async patientDisplayNameOf(consultation: NoteSubject): Promise<string | null> {
    try {
      const versionId = await this.contextItemRepository.findLatestContextSchemaVersionId(consultation.id, consultation.tenantId);
      if (!versionId) return null;
      const version = await this.schemaVersionRepository.findByIdOrNull(versionId);
      if (!version || version.tenantId !== consultation.tenantId) return null;

      const binding = openBindingsFromDefinition(version.definition).patientDisplay;
      if (!binding) return null;

      const item = await this.contextItemRepository.findLatestByKindKey(consultation.id, binding.kindKey);
      if (!item || item.consultationId !== consultation.id) return null;

      const raw = await contextItemDecryptor(this.contextItemRepository, this.secretsService)(item);
      if (!raw?.trim()) return null;
      const parsed: unknown = JSON.parse(raw);
      const value =
        typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>)[binding.field] : undefined;
      if (typeof value !== 'string') return null;
      const name = value.trim().slice(0, NOTIFICATION_PATIENT_DISPLAY_NAME_MAX);
      return name.length > 0 ? name : null;
    } catch {
      return null;
    }
  }

  private logFailure(consultationId: string, category: NoteCategory, error: unknown): void {
    this.logger.error({
      message: 'notification.producer_failed',
      consultationId,
      category,
      error: error instanceof Error ? error.name : 'unknown',
    });
  }
}
