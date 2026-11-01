/**
 * TASK-1114 — how a test panel mounted in the Agent Studio hands its run to the page: the header's
 * Run / Stop (and Ctrl/⌘+Enter, Esc) trigger the panel, and the inspector shows the panel's trace.
 * The same four callbacks as the frozen `TaskTestPanelProps`, plus the re-run the studio's own text
 * panels offer (AC-10: the request last sent, not the fields as they are now).
 */
import type { TaskTestPanelProps } from '../task-panels';

export interface StudioRunBridge extends Pick<TaskTestPanelProps, 'onTrace' | 'onRunningChange' | 'registerRun' | 'registerStop'> {
  registerRerun: (rerun: (() => void) | null) => void;
}
