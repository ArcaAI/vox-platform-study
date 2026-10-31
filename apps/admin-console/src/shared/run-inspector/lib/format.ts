/** TASK-1114 — display formatters of the Run Inspector (tabular, Intl-based, no date library). */
import type { RunTokens } from '@/shared/sandbox/api/run-protocol';
import type { CostEstimate } from './types';

const EM_DASH = '—';
const integer = new Intl.NumberFormat('en-US');

/** `410 ms`, `3.4 s`, `1 m 02 s`. */
export function formatMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return EM_DASH;
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return `${minutes} m ${String(seconds).padStart(2, '0')} s`;
}

/** Offset from the run's start: `+0.084 s`. */
export function formatOffset(ms: number): string {
  return `+${(Math.max(0, ms) / 1000).toFixed(3)} s`;
}

const pad = (value: number, width = 2) => String(value).padStart(width, '0');

/** Wall-clock time in the viewer's zone: `12:01:03.410`. */
export function formatClock(epochMs: number): string {
  const date = new Date(epochMs);
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
}

export function formatCount(value: number | null | undefined): string {
  return value === null || value === undefined || !Number.isFinite(value) ? EM_DASH : integer.format(value);
}

/** `1,204 → 380`. */
export function formatTokens(tokens: RunTokens | null | undefined): string {
  return tokens ? `${integer.format(tokens.in)} → ${integer.format(tokens.out)}` : EM_DASH;
}

/** `$0.004` — always rendered with an "est." label next to it (TASK-1083: cost is an estimate). */
export function formatCost(cost: CostEstimate | null | undefined): string {
  if (!cost) return EM_DASH;
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: cost.currency, minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(cost.amount);
  } catch {
    return `${cost.amount} ${cost.currency}`;
  }
}
