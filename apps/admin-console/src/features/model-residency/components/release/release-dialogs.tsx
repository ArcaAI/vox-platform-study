'use client';

/**
 * TASK-1178 C-5 SEAM — placeholder committed at gate G-1 (2026-11-12) so the tab shell (lane C1)
 * can import it. Lane C2 replaces the body; the export name and props are frozen.
 */
import type { ReleaseTarget } from '../../api/workspace-types';

export interface ReleaseDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  target: ReleaseTarget | null;
}

export function ReleaseDialog({ open }: ReleaseDialogProps) {
  return open ? <div data-slot="release-dialog" /> : null;
}
