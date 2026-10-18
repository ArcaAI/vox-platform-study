import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  Validate,
  ValidatorConstraint,
  type ValidatorConstraintInterface,
} from 'class-validator';

/** A NER label as the checkpoint emits it (`MEDICATION`, `SIGN_SYMPTOM`). */
const LABEL_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const MAX_TERM_LENGTH = 100;
const MAX_LIST_SIZE = 500;
const MAX_LABELS = 100;
const MAX_LEXICON_LABELS = 50;

const isTerm = (value: unknown): boolean => typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_TERM_LENGTH;
const isLabel = (value: unknown): boolean => typeof value === 'string' && LABEL_PATTERN.test(value);

/**
 * `labelTaxonomy.lexicon` — `{ <TARGET_LABEL>: { terms: string[] (1..500), from?: string[] (labels) } }`,
 * the shape `readNerLabelRules` reads. A record keyed by label cannot be expressed with nested
 * class-validator classes, so the whole value is checked here; any other key in an entry is refused.
 */
@ValidatorConstraint({ name: 'nerLabelLexicon', async: false })
export class NerLabelLexiconConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length > MAX_LEXICON_LABELS) return false;
    return entries.every(([label, entry]) => {
      if (!isLabel(label) || !entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
      const { terms, from, ...rest } = entry as Record<string, unknown>;
      if (Object.keys(rest).length > 0) return false;
      if (!Array.isArray(terms) || terms.length === 0 || terms.length > MAX_LIST_SIZE || !terms.every(isTerm)) return false;
      if (from === undefined) return true;
      return Array.isArray(from) && from.length > 0 && from.length <= MAX_LABELS && from.every(isLabel);
    });
  }

  defaultMessage(): string {
    return (
      `lexicon must be { <LABEL>: { terms: string[], from?: string[] } } — at most ${MAX_LEXICON_LABELS} labels, ` +
      `1..${MAX_LIST_SIZE} non-empty terms of at most ${MAX_TERM_LENGTH} characters, labels matching ${LABEL_PATTERN}, no other keys`
    );
  }
}

/**
 * TASK-1075 (owner decision 2026-10-18) — the NER Key Findings hygiene keys of
 * `AiModel._metadata.labelTaxonomy` on the wire (`readNerEntityHygiene` / `readNerLabelRules`).
 *
 * Only these keys (the five of TASK-1075 plus the five of TASK-1077: `dropLabels`, `allergyLabel`,
 * `allergyCues`, `allergyFrom`, `valueContextCues`): the classifier keys (`threshold`, `labels`, `tasks`, `benignLabels`) are
 * not declared, so the global `forbidNonWhitelisted` pipe refuses them. Each key the PATCH names
 * REPLACES the stored value whole (an empty list clears that pass); an omitted key keeps its value.
 */
export class NerLabelTaxonomyHygieneRequest {
  @ApiPropertyOptional({
    description:
      'Label correction: `{ <TARGET_LABEL>: { terms, from? } }` — a mention whose normalised text is one of `terms`, ' +
      'labelled one of `from` (any label when absent), is shown as `<TARGET_LABEL>`. Replaces the stored lexicon whole; `{}` clears it.',
    type: 'object',
    additionalProperties: true,
    example: { MEDICATION: { from: ['DISEASE_DISORDER'], terms: ['penicillin'] } },
  })
  @IsOptional()
  @IsObject()
  @Validate(NerLabelLexiconConstraint)
  lexicon?: Record<string, { terms: string[]; from?: string[] }>;

  @ApiPropertyOptional({
    type: [String],
    description: 'Generic single tokens that are never a finding on their own unless the lexicon labels them.',
    example: ['blood', 'hard'],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_LIST_SIZE)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  @MaxLength(MAX_TERM_LENGTH, { each: true })
  stoplist?: string[];

  @ApiPropertyOptional({
    type: [String],
    description: 'Words a span may add without becoming more specific.',
    example: ['a', 'the', 'mostly'],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_LIST_SIZE)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  @MaxLength(MAX_TERM_LENGTH, { each: true })
  fillerWords?: string[];

  @ApiPropertyOptional({ description: 'Minimum length of a digit-free span; shorter ones are dropped.', minimum: 1, maximum: 20, example: 3 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(20)
  minChars?: number;

  @ApiPropertyOptional({
    type: [String],
    description: 'Which label a text keeps when NER returns it under several — earlier wins. Distinct labels.',
    example: ['MEDICATION', 'DOSAGE', 'SIGN_SYMPTOM'],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_LABELS)
  @ArrayUnique()
  @IsString({ each: true })
  @Matches(LABEL_PATTERN, { each: true })
  labelPrecedence?: string[];

  @ApiPropertyOptional({
    type: [String],
    description:
      'TASK-1077 — labels that describe rather than find (e.g. `DETAILED_DESCRIPTION`, `HISTORY`): a span under one is no ' +
      'Key Finding unless it holds a lexicon term. Distinct labels; `[]` clears it.',
    example: ['DETAILED_DESCRIPTION', 'HISTORY'],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_LABELS)
  @ArrayUnique()
  @IsString({ each: true })
  @Matches(LABEL_PATTERN, { each: true })
  dropLabels?: string[];

  @ApiPropertyOptional({
    description:
      'TASK-1077 — the label a mention the note states as an allergy is shown with ("allergic to penicillin" → penicillin). ' +
      'Takes effect only together with `allergyCues`.',
    example: 'ALLERGY',
  })
  @IsOptional()
  @IsString()
  @Matches(LABEL_PATTERN)
  allergyLabel?: string;

  @ApiPropertyOptional({
    type: [String],
    description:
      'TASK-1077 — phrases that state an allergy: a mention preceded by one (only spaces, `:`, filler words or a list of other ' +
      'mentions between) or directly followed by one is relabelled `allergyLabel`.',
    example: ['allergic to', 'allergy to', 'allergies', 'allergy'],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_LIST_SIZE)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  @MaxLength(MAX_TERM_LENGTH, { each: true })
  allergyCues?: string[];

  @ApiPropertyOptional({
    type: [String],
    description: 'TASK-1077 — the labels the allergy relabel applies to; any label when absent. Distinct labels.',
    example: ['MEDICATION', 'DISEASE_DISORDER', 'OTHER_ENTITY'],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_LABELS)
  @ArrayUnique()
  @IsString({ each: true })
  @Matches(LABEL_PATTERN, { each: true })
  allergyFrom?: string[];

  @ApiPropertyOptional({
    type: [String],
    description:
      'TASK-1077 — words naming a bare ratio\'s measurement: a bare "150/95" is served as the note\'s own "BP 150/95" when one ' +
      'precedes it in the note, and dropped when none does.',
    example: ['bp', 'blood pressure'],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_LIST_SIZE)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  @MaxLength(MAX_TERM_LENGTH, { each: true })
  valueContextCues?: string[];
}
