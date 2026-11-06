/**
 * BUG-063 (OD-5): measure abbreviation density and lab layout from the clinician's own text.
 *
 * Runs on UNREDACTED text, so the only thing allowed out is the two closed enum values below: no
 * count, ratio, matched word or fragment is returned or logged. The caller passes doctor-written
 * text only, never an `AI DRAFT` block. Word lists and thresholds are config (`dna-style.*`).
 */
export type MeasuredAbbreviationFrequency = 'low' | 'medium' | 'high';
export type LabRepresentation = 'markdown_table' | 'inline_slash' | 'none';

export interface StyleMeasurementConfig {
  abbreviationTerms: readonly string[];
  /** Percent of words at or above which the frequency is `medium`. */
  abbreviationMediumAt: number;
  /** Percent of words at or above which the frequency is `high`. */
  abbreviationHighAt: number;
  abbreviationMinWords: number;
  labTerms: readonly string[];
  labSlashMinCount: number;
  maxChars: number;
}

/** `null` means "not measured": the model's value stands, or no lab line renders. */
export interface MeasuredStyle {
  abbreviationFrequency: MeasuredAbbreviationFrequency | null;
  labRepresentation: LabRepresentation | null;
}

/** The rendered wording (OD-4). `none` has no line. */
export const LAB_REPRESENTATION_LABELS: Partial<Record<LabRepresentation, string>> = {
  markdown_table: 'Markdown Table',
  inline_slash: 'Inline Slash Notation',
};

const TOKEN = /[\p{L}\p{N}]+(?:[/'.-][\p{L}\p{N}]+)*/gu;
const HAS_LETTER = /\p{L}/u;
const SLASH_GROUP = /(?<![\d./])\d+(?:\.\d+)?(?:\/\d+(?:\.\d+)?){2,}(?![\d/])/g;

export function measureStyleFeatures(texts: readonly string[], config: StyleMeasurementConfig): MeasuredStyle {
  const bounded = withinBudget(texts, config.maxChars);
  return {
    abbreviationFrequency: measureAbbreviations(bounded, config),
    labRepresentation: measureLabLayout(bounded, config),
  };
}

function withinBudget(texts: readonly string[], maxChars: number): string[] {
  const kept: string[] = [];
  let remaining = maxChars;
  for (const text of texts) {
    if (remaining <= 0) break;
    kept.push(text.slice(0, remaining));
    remaining -= text.length;
  }
  return kept;
}

/** How many listed terms a token holds: `c/o` is one term, `BP/HR` is two. Case-sensitive, so `AS` is not `as`. */
function listedTermsIn(token: string, terms: ReadonlySet<string>): number {
  if (terms.has(token)) return 1;
  return token.includes('/') ? token.split('/').filter((part) => terms.has(part)).length : 0;
}

function measureAbbreviations(texts: readonly string[], config: StyleMeasurementConfig): MeasuredAbbreviationFrequency | null {
  if (config.abbreviationTerms.length === 0) return null;
  const terms = new Set(config.abbreviationTerms);
  let words = 0;
  let listed = 0;
  for (const text of texts) {
    for (const token of text.match(TOKEN) ?? []) {
      if (!HAS_LETTER.test(token)) continue;
      words += 1;
      listed += listedTermsIn(token, terms);
    }
  }
  if (words < config.abbreviationMinWords) return null;
  const percent = (listed / words) * 100;
  if (percent >= config.abbreviationHighAt) return 'high';
  return percent >= config.abbreviationMediumAt ? 'medium' : 'low';
}

function measureLabLayout(texts: readonly string[], config: StyleMeasurementConfig): LabRepresentation | null {
  if (config.labTerms.length === 0) return null;
  const terms = new Set(config.labTerms);
  let tables = 0;
  let slashGroups = 0;
  for (const text of texts) {
    const { labTables, outsideTables } = readTables(text, terms);
    tables += labTables;
    slashGroups += countSlashGroups(outsideTables);
  }
  if (slashGroups >= config.labSlashMinCount && slashGroups > tables) return 'inline_slash';
  return tables > 0 ? 'markdown_table' : 'none';
}

/** A Markdown table is a pipe row, then a separator row, then any further pipe rows. */
function readTables(text: string, labTerms: ReadonlySet<string>): { labTables: number; outsideTables: string } {
  const lines = text.split('\n');
  const outside: string[] = [];
  let labTables = 0;
  let index = 0;
  while (index < lines.length) {
    const line = lines[index]!;
    if (index > 0 && isSeparatorRow(line) && lines[index - 1]!.includes('|')) {
      let end = index + 1;
      while (end < lines.length && lines[end]!.includes('|')) end += 1;
      const tokens =
        lines
          .slice(index - 1, end)
          .join('\n')
          .match(TOKEN) ?? [];
      if (tokens.some((token) => listedTermsIn(token, labTerms) > 0)) labTables += 1;
      outside.pop();
      index = end;
    } else {
      outside.push(line);
      index += 1;
    }
  }
  return { labTables, outsideTables: outside.join('\n') };
}

function isSeparatorRow(line: string): boolean {
  return line.includes('|') && line.includes('-') && /^[\s|:-]+$/.test(line);
}

function countSlashGroups(text: string): number {
  return (text.match(SLASH_GROUP) ?? []).filter((group) => !isDateShaped(group.split('/'))).length;
}

function isDateShaped(parts: readonly string[]): boolean {
  if (parts.length !== 3 || parts.some((part) => !/^\d+$/.test(part))) return false;
  const [first, second, third] = parts as [string, string, string];
  if (first.length === 4 || third.length === 4) return true;
  const [a, b] = [Number(first), Number(second)];
  return third.length === 2 && a <= 31 && b <= 31 && (a <= 12 || b <= 12);
}
