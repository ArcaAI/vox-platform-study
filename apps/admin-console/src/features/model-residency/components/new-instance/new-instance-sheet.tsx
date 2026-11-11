'use client';

/**
 * TASK-1178 C-5 SEAM — placeholder committed at gate G-1 (2026-11-12) so the tab shell (lane C1)
 * can import it. Lane C2 replaces the body; the export name and props are frozen.
 */
export interface NewInstanceSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Pre-selected registry model slug (e.g. from the Models tab). */
  initialModel?: string;
}

export function NewInstanceSheet({ open }: NewInstanceSheetProps) {
  return open ? <div data-slot="new-instance-sheet" /> : null;
}
