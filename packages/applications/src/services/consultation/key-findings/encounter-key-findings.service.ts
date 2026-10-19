import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { ContextItemRepository, NamedEntityRepository, SYSTEM_TENANT_ID } from '@arcaai/domains';
import type { IActiveUserContext } from '../../../interfaces';
import { IAiRoutingPolicyService } from '../../ai-routing-policy/IAiRoutingPolicyService';
import type { EntityHygieneConfig } from '../live-documentation/realtime/entity-hygiene';
import { NLP_NER_TASK_KEY, readNerEntityHygiene, resolveSystemTaskModel } from '../shared/resolveNerModelSelection';
import { EffectiveSettingsService } from '../../settings-registry/effective-settings.service';
import { resolvePlatformOutputLanguage } from '../summary/platform-output-language';
import { buildKeyFindings, type BuildKeyFindingsOptions, type KeyFindingSectionSpan } from './build-key-findings';
import type { KeyFindingDto } from './dto/key-finding.dto';

/** The row's hygiene config plus the per-call script rule (TASK-1079 r15). */
type BuildKeyFindingsHygiene = Omit<BuildKeyFindingsOptions, 'sections'>;

/** The `metaData.subType` of the live note's durable snapshot — one row per encounter. */
const LIVE_SNAPSHOT_SUBTYPE = 'LIVE_SOAP_SNAPSHOT';

export interface EncounterKeyFindings {
  keyFindings: KeyFindingDto[];
  /** The encounter the findings belong to (= the note's `encounterSeq`). */
  keyFindingsEncounterSeq: number;
}

export interface KeyFindingsNote {
  consultationId: string;
  encounterSeq?: number | null;
  content?: string | null;
  sections?: readonly KeyFindingSectionSpan[];
}

/**
 * TASK-1074 (key-findings contract) — the Key Findings HOPE serves WITH an encounter's note.
 *
 * Storage is the one the live lane already writes per encounter: the encounter's live-note snapshot
 * (`PRE_SUMMARY`, `metaData.subType = LIVE_SOAP_SNAPSHOT`, one row per `encounterSeq`) and the
 * NamedEntity rows hung off it — what the clinician saw as Key Findings while that note was being
 * written. No second copy is stored: a copy on the note would go stale the moment a clinician edits
 * it, and every note-writing path (finalize, re-draft, regenerate) would have to keep it in step.
 *
 * Read-side, the findings get the SAME hygiene as the live lane (`buildKeyFindings`) with the label
 * rules of the selected `nlp.ner` model, and are located in the note content being served.
 *
 * Enrichment, never a precondition: `null` (field absent — the client keeps its own cache) when the
 * note has no encounter or the entity read fails; an unresolvable NER election only drops the label
 * rules. An encounter with no stored live entities answers an EMPTY list — "this note has none".
 */
@Injectable()
export class EncounterKeyFindingsService {
  private readonly logger = new Logger(EncounterKeyFindingsService.name);

  constructor(
    private readonly contextItemRepository: ContextItemRepository,
    private readonly namedEntityRepository: NamedEntityRepository,
    private readonly cls: ClsService<IActiveUserContext>,
    @Optional() @Inject(IAiRoutingPolicyService) private readonly routingPolicies?: IAiRoutingPolicyService,
    // TASK-1079 r15 (lane K2) — the note's output language, for the script rule (`latinScriptOnly`).
    @Optional() @Inject(EffectiveSettingsService) private readonly effectiveSettings?: EffectiveSettingsService,
  ) {}

  async forNote(note: KeyFindingsNote): Promise<EncounterKeyFindings | null> {
    return (await this.forNotes([note]))[0];
  }

  /**
   * Batched `forNote`: one snapshot read per consultation, one entity read per snapshot and one
   * hygiene election for the whole batch, however many notes ask (TASK-1079 r14-u — the history feed
   * used to repeat all three per NOTE item). Result order matches `notes`.
   */
  async forNotes(notes: readonly KeyFindingsNote[]): Promise<Array<EncounterKeyFindings | null>> {
    const snapshotsByConsultation = new Map<string, Promise<Array<{ id: string; encounterSeq: number }>>>();
    const entitiesBySnapshot = new Map<string, Promise<Array<{ text: string; type: string }>>>();
    let hygiene: Promise<BuildKeyFindingsHygiene> | null = null;

    const snapshotsOf = (consultationId: string) => {
      let found = snapshotsByConsultation.get(consultationId);
      if (!found) {
        found = this.contextItemRepository
          .findPreSummaries(consultationId)
          .then((rows) =>
            rows
              .filter((row) => (row.metaData as Record<string, unknown> | null | undefined)?.subType === LIVE_SNAPSHOT_SUBTYPE)
              .map((row) => ({ id: row.id, encounterSeq: row.encounterSeq ?? 1 })),
          );
        snapshotsByConsultation.set(consultationId, found);
      }
      return found;
    };
    const entitiesOf = (snapshotId: string) => {
      let found = entitiesBySnapshot.get(snapshotId);
      if (!found) {
        found = this.namedEntityRepository
          .findByContextItem(snapshotId)
          .then((rows) => rows.map((row) => ({ text: row.text ?? '', type: row.className ?? '' })));
        entitiesBySnapshot.set(snapshotId, found);
      }
      return found;
    };

    return Promise.all(
      notes.map(async (note): Promise<EncounterKeyFindings | null> => {
        const encounterSeq = note.encounterSeq;
        if (typeof encounterSeq !== 'number') return null;
        let entities: Array<{ text: string; type: string }>;
        try {
          const snapshots = (await snapshotsOf(note.consultationId)).filter((snapshot) => snapshot.encounterSeq === encounterSeq);
          entities = (await Promise.all(snapshots.map((snapshot) => entitiesOf(snapshot.id)))).flat();
        } catch (error) {
          this.logger.warn({
            message: 'Key findings could not be read for the note — served without them',
            consultationId: note.consultationId,
            encounterSeq,
            error: error instanceof Error ? error.message : String(error),
          });
          return null;
        }
        let config: BuildKeyFindingsHygiene = {};
        if (entities.length > 0) {
          hygiene ??= this.hygiene();
          config = await hygiene;
        }
        return {
          keyFindings: buildKeyFindings(entities, note.content ?? '', { ...config, ...(note.sections ? { sections: note.sections } : {}) }),
          keyFindingsEncounterSeq: encounterSeq,
        };
      }),
    );
  }

  /**
   * The selected `nlp.ner` row's hygiene (TASK-1075) beside the script rule: while the note's output
   * language is English (the owner's English-only rule), no finding in another script — the same
   * `latinScriptOnly` the live lane passes (`LiveDocumentationService.entityHygieneFor`, TASK-1079 r15).
   */
  private async hygiene(): Promise<BuildKeyFindingsHygiene> {
    const [row, outputLanguage] = await Promise.all([
      this.rowHygiene(),
      resolvePlatformOutputLanguage(this.effectiveSettings, this.cls.get('tenantId') || SYSTEM_TENANT_ID, this.logger),
    ]);
    return { ...row, latinScriptOnly: outputLanguage.tag.split('-')[0]!.toLowerCase() === 'en' };
  }

  /** The selected `nlp.ner` row's `labelTaxonomy` hygiene config (TASK-1075); `{}` when the election cannot be read. */
  private async rowHygiene(): Promise<EntityHygieneConfig> {
    try {
      const model = await resolveSystemTaskModel(this.routingPolicies, this.cls, this.logger, NLP_NER_TASK_KEY);
      return readNerEntityHygiene(model.metaData);
    } catch (error) {
      this.logger.warn({
        message: 'NER label rules unavailable for the note`s key findings — served without label correction',
        error: error instanceof Error ? error.message : String(error),
      });
      return {};
    }
  }
}
