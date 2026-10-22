/**
 * TASK-1001 wave 4 gave the live note a translate-only retry for any section write that carried Indic
 * script. TASK-1092 NL (owner directive 2026-10-22: "For English transcription, we accept the
 * Malayalam-mixed text as a model limitation. Do NOT filter any words.") retires it: the text a
 * section write carries is never translated, replaced or dropped. What is left is DETECTION — a count
 * for the flush log line, never the text.
 */
import type { TurnSectionWrite } from './turn-contract';

/**
 * Devanagari through Sinhala (U+0900–U+0DFF): Malayalam, Tamil, Telugu, Kannada, Hindi and the
 * other scripts a code-switched Indian consultation can carry.
 */
const INDIC_SCRIPT = /[ऀ-෿]/g;

export function countIndicScript(text: string): number {
  return text ? (text.match(INDIC_SCRIPT) ?? []).length : 0;
}

/** How many of a turn's section writes carry Indic script. Detection only. */
export function countScriptWrites(writes: readonly TurnSectionWrite[]): number {
  return writes.filter((write) => countIndicScript(write.content) > 0).length;
}
