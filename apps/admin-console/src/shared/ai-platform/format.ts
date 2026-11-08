const EM_DASH = '—';

/** 640 → "640 ms", 3400 → "3.4 s", 125000 → "2 min 5 s". */
export function formatLatency(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || Number.isNaN(ms)) return EM_DASH;
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const seconds = ms / 1000;
  if (seconds < 100) return `${Number.isInteger(seconds) ? seconds : seconds.toFixed(1)} s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes} min ${Math.round(seconds - minutes * 60)} s`;
}

/** 1.94 → "1.9%". */
export function formatPercent(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return EM_DASH;
  return `${Number.isInteger(value) ? value : value.toFixed(1)}%`;
}

/** A budget in ms as the board writes it: 4000 → "4 s", 60000 → "60 s". */
export function formatBudget(ms: number): string {
  return `${Math.round(ms / 1000)} s`;
}

export function pluralize(count: number, one: string, many = `${one}s`): string {
  return `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;
}
