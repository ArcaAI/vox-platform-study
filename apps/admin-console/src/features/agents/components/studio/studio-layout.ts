/**
 * TASK-1114 AC-8 — the studio's pane sizes, persisted PER VIEWER (this browser). A convenience,
 * never state that must survive: every read and write is guarded, and the defaults render when
 * storage is unavailable (private window, blocked site data).
 */
import type { RunInspectorLayout, RunInspectorLayouts } from '@/shared/run-inspector';

export interface StudioLayout {
  /** `{ config, test, inspector }` (percentages). */
  panes?: RunInspectorLayout;
  inspector?: RunInspectorLayouts;
}

const KEY = 'hope.agent-studio.layout.v1';

export function readStudioLayout(): StudioLayout {
  try {
    if (typeof window === 'undefined') return {};
    const raw = window.localStorage.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as StudioLayout) : {};
  } catch {
    return {};
  }
}

export function writeStudioLayout(layout: StudioLayout): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(layout));
  } catch {
    // Storage unavailable: the sizes simply are not remembered.
  }
}
