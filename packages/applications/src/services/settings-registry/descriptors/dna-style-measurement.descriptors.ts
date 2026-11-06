// BUG-063 (OD-5, OD-12): what the DNA processor measures from a clinician's own text.
//
// Platform default (SYSTEM row → code default) that a tenant admin may override for their own
// tenant. The word lists are a taxonomy, so their code default is empty and the content lives only
// in the seeded SYSTEM row: an empty abbreviation list leaves the model's value in place, and an
// empty lab list renders no lab line. Terms are single tokens, matched case-sensitively.
import { SettingDescriptor } from '../registry.types';
import { DNA_REGEN_CATEGORY } from './dna-regeneration.descriptors';

export const DNA_STYLE_KEYS = {
  abbreviationTerms: 'dna-style.abbreviation-terms',
  abbreviationMediumAt: 'dna-style.abbreviation-medium-at',
  abbreviationHighAt: 'dna-style.abbreviation-high-at',
  abbreviationMinWords: 'dna-style.abbreviation-min-words',
  labTerms: 'dna-style.lab-terms',
  labSlashMinCount: 'dna-style.lab-slash-min-count',
} as const;

export const DNA_STYLE_DEFAULTS = {
  abbreviationMediumAt: 2,
  abbreviationHighAt: 8,
  abbreviationMinWords: 50,
  labSlashMinCount: 2,
} as const;

function validTerms(value: unknown): string | undefined {
  if (!Array.isArray(value)) return 'must be an array of terms';
  const valid = value.every((term) => typeof term === 'string' && /^\S+$/.test(term));
  return valid ? undefined : 'every term must be one non-empty word with no spaces';
}

function positiveNumber(value: unknown): string | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? undefined : 'must be a number above 0';
}

function positiveInteger(value: unknown): string | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 ? undefined : 'must be an integer ≥ 1';
}

const common = {
  tier: 'global-kv',
  sensitivity: 'internal',
  maxScope: 'tenant',
  editableBy: 'GlobalSetting',
  failMode: 'open-to-default',
  category: DNA_REGEN_CATEGORY,
} as const;

export const DNA_STYLE_SETTINGS: SettingDescriptor[] = [
  {
    ...common,
    key: DNA_STYLE_KEYS.abbreviationTerms,
    dataType: 'string[]',
    label: 'DNA abbreviation word list',
    description:
      'Abbreviations counted when measuring how often a clinician abbreviates. One word per entry, matched case-sensitively. Empty turns the measurement off, and the analyst model`s answer is used.',
    default: [],
    validate: validTerms,
  },
  {
    ...common,
    key: DNA_STYLE_KEYS.abbreviationMediumAt,
    dataType: 'number',
    label: 'DNA abbreviation medium threshold (%)',
    description: 'Listed abbreviations as a percent of words at or above which frequency is medium. Default 2.',
    default: DNA_STYLE_DEFAULTS.abbreviationMediumAt,
    validate: positiveNumber,
  },
  {
    ...common,
    key: DNA_STYLE_KEYS.abbreviationHighAt,
    dataType: 'number',
    label: 'DNA abbreviation high threshold (%)',
    description: 'Listed abbreviations as a percent of words at or above which frequency is high. Default 8.',
    default: DNA_STYLE_DEFAULTS.abbreviationHighAt,
    validate: positiveNumber,
  },
  {
    ...common,
    key: DNA_STYLE_KEYS.abbreviationMinWords,
    dataType: 'number',
    label: 'DNA abbreviation minimum words',
    description: 'Below this many words the text is too short to measure, and the analyst model`s answer is used. Default 50.',
    default: DNA_STYLE_DEFAULTS.abbreviationMinWords,
    validate: positiveInteger,
  },
  {
    ...common,
    key: DNA_STYLE_KEYS.labTerms,
    dataType: 'string[]',
    label: 'DNA lab word list',
    description:
      'Lab names that mark a Markdown table as a lab table. One word per entry, matched case-sensitively. Empty turns lab layout measurement off, and no lab line is written.',
    default: [],
    validate: validTerms,
  },
  {
    ...common,
    key: DNA_STYLE_KEYS.labSlashMinCount,
    dataType: 'number',
    label: 'DNA inline slash minimum count',
    description: 'How many number groups such as 138/4.1/102 a clinician`s text needs before it counts as inline slash notation. Default 2.',
    default: DNA_STYLE_DEFAULTS.labSlashMinCount,
    validate: positiveInteger,
  },
];
