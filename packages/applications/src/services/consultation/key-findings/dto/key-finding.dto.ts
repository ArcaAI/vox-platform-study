import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * TASK-1074 (key-findings contract) — one Key Finding of an encounter, served WITH that encounter's
 * note. `start`/`end` index THE NOTE CONTENT it is served with; absent when that note does not carry
 * the mention verbatim (a finding is a transcript fact, the note may word it differently).
 */
export class KeyFindingDto {
  @ApiProperty({ description: 'The mention as spoken (after the entity hygiene: never a sentence, never a repeat)' })
  text: string;

  @ApiProperty({ description: 'The entity label (after the NER model`s label rules, e.g. `MEDICATION`)' })
  type: string;

  @ApiPropertyOptional({ description: 'Character offset in the note `content` it is served with where the mention starts' })
  start?: number;

  @ApiPropertyOptional({ description: 'Character offset in that `content` where the mention ends (exclusive)' })
  end?: number;

  @ApiPropertyOptional({ description: 'The `sectionKey` of the note section containing `start` (as `sections[].sectionKey`)' })
  sectionKey?: string;
}
