import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { NOTE_COVERAGE_STATUSES, NOTE_ENCOUNTER_RENDERINGS } from '../../note-composition/note-plan.types';
import {
  COVERAGE_GAP_CATEGORIES,
  type CoverageGapCategory,
  type NoteCoverageGap,
  type NoteCoverageGaps,
  type NoteCoverageStatus,
} from '../note-coverage-gaps';

export class NoteCoverageGapResponse implements NoteCoverageGap {
  @ApiProperty({
    description:
      'The coverage check that raised the gap, verbatim from the stored report (`missing_fact`, `number_mismatch`, `unresolved_citation`, `ungrounded`, `ledger_unavailable`, `ledger_disabled`).',
    example: 'ungrounded',
  })
  kind!: string;

  @ApiProperty({
    enum: COVERAGE_GAP_CATEGORIES,
    description: 'The safety category the gap touches, derived from the fact kind or the check that raised it.',
  })
  category!: CoverageGapCategory;

  @ApiProperty({ description: '`true` for an allergy, medication or vital gap.' })
  safetyCritical!: boolean;

  @ApiProperty({ type: String, nullable: true, description: 'The note section the gap sits in.', example: 'medications_allergies' })
  sectionKey!: string | null;

  @ApiProperty({ type: String, nullable: true, description: 'That section`s heading as the note states it.', example: 'Medications & Allergies' })
  sectionTitle!: string | null;

  @ApiProperty({ description: 'The coverage report`s own sentence, verbatim. Patient data.' })
  detail!: string;

  @ApiProperty({ type: String, nullable: true, description: 'The source label the gap names, when it names one.', example: 'S7 E1' })
  source!: string | null;
}

export class NoteCoverageCountsResponse {
  @ApiProperty() total!: number;
  @ApiProperty() safetyCritical!: number;
}

export class NotePromptEncounterResponse {
  @ApiProperty({ description: 'The encounter`s sequence number in the consultation.', example: 2 }) seq!: number;
  @ApiProperty({ description: 'How many transcript segments the encounter has.', example: 188 }) segmentCount!: number;
  @ApiProperty({
    enum: NOTE_ENCOUNTER_RENDERINGS,
    description: 'How the prompt carried it: `verbatim` (the transcript itself) or `ledger_cited` (its cited fact ledger).',
  })
  rendered!: (typeof NOTE_ENCOUNTER_RENDERINGS)[number];
}

export class NotePromptSourcesResponse {
  @ApiProperty({ type: NotePromptEncounterResponse, isArray: true, description: 'Every encounter the note`s prompt held.' })
  encounters!: NotePromptEncounterResponse[];
  @ApiProperty({ description: 'How many results the prompt held.' }) resultCount!: number;
  @ApiProperty({ description: 'How many attachment transcripts the prompt held.' }) attachmentTranscriptCount!: number;
}

export class NoteCoverageGapsResponse implements NoteCoverageGaps {
  @ApiProperty({ description: 'The NOTE (RAW_SUMMARY) context item id.' }) noteId!: string;
  @ApiProperty() consultationId!: string;
  @ApiProperty({ type: Number, nullable: true, description: 'The encounter the note was written in.' }) encounterSeq!: number | null;
  @ApiProperty({ description: '`false` when no coverage report was stored for the note (it then carries no gaps).' }) available!: boolean;
  @ApiProperty({
    enum: NOTE_COVERAGE_STATUSES,
    nullable: true,
    description:
      'The stored report`s status: `complete`, `gaps`, or `unchecked` (the check did not run, or ran before the encounter`s final transcript). `null` when `available` is `false`.',
  })
  status!: NoteCoverageStatus | null;
  @ApiProperty({ description: '`true` when the coverage check left gaps a reviewer must resolve.' }) reviewRequired!: boolean;
  @ApiProperty({ type: NoteCoverageCountsResponse }) counts!: NoteCoverageCountsResponse;
  @ApiProperty({ type: NoteCoverageGapResponse, isArray: true, description: 'Safety-critical gaps first, then in the note`s section order.' })
  gaps!: NoteCoverageGapResponse[];
  @ApiPropertyOptional({
    type: NotePromptSourcesResponse,
    nullable: true,
    description:
      'What the note`s prompt held, so a reader can tell an encounter left out of the prompt from one the note did not cite. Ids and counts only. `null` when `available` is `false`, or the report was stored before this field existed.',
  })
  promptSources!: NotePromptSourcesResponse | null;
}
