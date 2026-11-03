import type { StatusColorRole } from '@arcaai/ui/components/shared/status-badge';

/**
 * BUG-041 — a governing run that failed while the consultation is not STOPPED leaves `processing`
 * untouched (a failed run is not a failed consultation), so without this chip a consultation that
 * keeps recording after its workflow died reads as perfectly healthy.
 */
const GOVERNING_RUN_CHIP: Partial<Record<string, { label: string; role: StatusColorRole }>> = {
  FAILED: { label: 'Workflow failed', role: 'destructive' },
  TIMED_OUT: { label: 'Workflow timed out', role: 'warning' },
};

/** What a governing run's status says to a person; null when it says nothing is wrong. */
export function governingRunChip(status: string | null | undefined): { label: string; role: StatusColorRole } | null {
  return (status ? GOVERNING_RUN_CHIP[status] : undefined) ?? null;
}
