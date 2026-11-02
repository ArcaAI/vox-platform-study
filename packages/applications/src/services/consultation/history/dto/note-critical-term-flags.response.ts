import { ApiProperty } from '@nestjs/swagger';
import {
  NOTE_CRITICAL_TERM_FLAG_SOURCES,
  type NoteCriticalTermFlag,
  type NoteCriticalTermFlags,
  type NoteCriticalTermFlagSource,
  type NoteFlaggedLine,
} from '../note-critical-term-flags';

export class NoteCriticalTermFlagResponse implements NoteCriticalTermFlag {
  @ApiProperty({ enum: NOTE_CRITICAL_TERM_FLAG_SOURCES, description: 'What raised it: a transcript segment the line cites, or the side check.' })
  source!: NoteCriticalTermFlagSource;

  @ApiProperty({ description: 'The rule that raised it.', example: 'quantity_out_of_band' })
  kind!: string;

  @ApiProperty({ description: 'Why it was raised.', example: 'weight_kg' })
  reason!: string;

  @ApiProperty({ description: 'The flagged words. Patient data.', example: '366kg' })
  text!: string;

  @ApiProperty({ description: 'The segment label or labels the flag rests on.', example: 'S12' })
  label!: string;
}

export class NoteFlaggedLineResponse implements NoteFlaggedLine {
  @ApiProperty({ description: '0-based index of the line in the note, split on newlines.' }) lineIndex!: number;
  @ApiProperty({ description: 'The line exactly as the note stores it. Patient data.' }) line!: string;
  @ApiProperty({ type: [NoteCriticalTermFlagResponse] }) flags!: NoteCriticalTermFlagResponse[];
}

export class NoteCriticalTermFlagCountsResponse {
  @ApiProperty() flaggedLines!: number;
  @ApiProperty() flags!: number;
  @ApiProperty({ description: 'Every flag on the consultation`s unedited transcript segments, cited or not.' }) transcriptFlags!: number;
}

export class NoteCriticalTermFlagsResponse implements NoteCriticalTermFlags {
  @ApiProperty({ description: 'The NOTE (RAW_SUMMARY) context item id.' }) noteId!: string;
  @ApiProperty() consultationId!: string;
  @ApiProperty({ description: '`false` when the note text could not be read.' }) available!: boolean;
  @ApiProperty({ type: NoteCriticalTermFlagCountsResponse }) counts!: NoteCriticalTermFlagCountsResponse;
  @ApiProperty({ type: [NoteFlaggedLineResponse], description: 'The flagged lines, in note order.' }) lines!: NoteFlaggedLineResponse[];
}
