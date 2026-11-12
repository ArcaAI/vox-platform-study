/**
 * @arcaai/room - Debug Logger Utility
 *
 * Lightweight console-based debug logging for audio pipeline diagnostics.
 * Used by all @arcaai plugin packages when debugMode is enabled.
 */

import { getLogger } from './logger.js';

const PREFIX = '[ARCAAI:DEBUG]';

/**
 * A single word-level timestamp entry for debug transcript output.
 */
export interface DebugTranscriptWord {
  word: string;
  confidence: number;
  start: number;
  end: number;
}

/**
 * Structured transcript entry logged when debugMode is enabled.
 * Matches the required JSON schema for debug output.
 */
export interface DebugTranscriptEntry {
  segment: number;
  speaker: string;
  start: number;
  end: number;
  duration: number;
  inference: number;
  words?: DebugTranscriptWord[];
}

/**
 * Round a number to the specified decimal places.
 */
function round(value: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}

/**
 * Format a DebugTranscriptEntry with the required precision:
 * - times (start, end, duration): 3 decimal places
 * - inference: 4 decimal places
 * - confidence: 3 decimal places
 */
function formatTranscriptEntry(entry: DebugTranscriptEntry): Record<string, unknown> {
  const formatted: Record<string, unknown> = {
    segment: entry.segment,
    speaker: entry.speaker,
    start: round(entry.start, 3),
    end: round(entry.end, 3),
    duration: round(entry.duration, 3),
    inference: round(entry.inference, 4),
  };

  // TASK-1180 FE-4: counts and timings only. The words themselves are clinical text and are
  // never printed, not even in debugMode.
  if (entry.words && entry.words.length > 0) {
    formatted.wordCount = entry.words.length;
    formatted.wordsStart = round(entry.words[0]!.start, 3);
    formatted.wordsEnd = round(entry.words[entry.words.length - 1]!.end, 3);
  }

  return formatted;
}

/**
 * Log a general debug message through the host logger (silent unless `setLogger` was called).
 * Callers gate on their own `debugMode`.
 */
export function debugLog(component: string, message: string, data?: unknown): void {
  if (data !== undefined) {
    getLogger().debug(`${PREFIX} [${component}] ${message}`, { data });
  } else {
    getLogger().debug(`${PREFIX} [${component}] ${message}`);
  }
}

/**
 * Log a component's configuration as formatted JSON.
 */
export function debugLogConfig(component: string, config: Record<string, unknown>): void {
  getLogger().debug(`${PREFIX} [${component}] Configuration:\n${JSON.stringify(config, null, 2)}`);
}

/**
 * Log a structured transcript entry: timings and counts, never transcript text.
 */
export function debugLogTranscript(component: string, transcript: DebugTranscriptEntry): void {
  const formatted = formatTranscriptEntry(transcript);
  getLogger().debug(`${PREFIX} [${component}] Transcript:\n${JSON.stringify(formatted, null, 2)}`);
}
