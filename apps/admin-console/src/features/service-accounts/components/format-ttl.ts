/** 900 → "15 min", 90 → "90 s", 3600 → "60 min". */
export function formatTtl(seconds: number): string {
  return seconds % 60 === 0 ? `${seconds / 60} min` : `${seconds} s`;
}
