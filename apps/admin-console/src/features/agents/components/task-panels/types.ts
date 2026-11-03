/**
 * TASK-1114 W2 — the frozen slot between the Agent Studio (L-AGENT-STUDIO) and the per-task test
 * panels (L-AGENT-MEDIA). The studio owns the page, the header Run/Stop and the Run Inspector; a
 * panel owns its task's input and result. Changing this shape is a contract change, not a lane edit.
 */
import type { RunTrace } from '@/shared/run-inspector';
import type { Agent } from '../../api';

/** Which row a test exercises: the open draft (`admin/agents/:id/test`) or the ACTIVE version (business plane). */
export type TaskTestTarget = 'draft' | 'active';

export interface LiveRunOutcome {
  runId: string;
  status: 'COMPLETED' | 'FAILED' | 'CANCELLED';
  /** The run's final output (`GET agents/:slug/runs/:runId/result`), `null` when it has none. */
  output: unknown;
  /** Why a FAILED run failed: the gateway's fixed code and message (`GET agents/:slug/runs/:runId`, or the trace's `run.failed`). */
  error?: { code: string; message: string };
}

export interface TaskTestPanelProps {
  /** The row under test — the open draft, or the ACTIVE version. */
  agent: Agent;
  target: TaskTestTarget;
  /**
   * Live only, for the v2 run tasks (TEXT_GENERATION, NAMED_ENTITY_RECOGNITION): start a TEST run
   * (`POST agents/:slug/runs?runKind=test`). The studio streams that run's admin trace into the
   * inspector itself and resolves once the run settles; aborting the signal cancels the run.
   */
  startLiveRun: (body: Record<string, unknown>, signal: AbortSignal) => Promise<LiveRunOutcome>;
  /** For everything that is not a live v2 run (draft results, STT, TTS): the trace to show, built with the inspector adapters. `null` clears it. */
  onTrace: (trace: RunTrace | null) => void;
  onRunningChange: (running: boolean) => void;
  /** The panel's run action, so the header Run and Ctrl/⌘+Enter trigger it; `null` while it cannot run (no input yet). */
  registerRun: (run: (() => void) | null) => void;
  /** The panel's cancel, so the header Stop triggers it; `null` while nothing is running. */
  registerStop: (stop: (() => void) | null) => void;
}

/** The text task's structured-output view (the studio mounts it under its own text run). */
export interface StructuredOutputViewProps {
  output: unknown;
  /** The agent's authored output JSON schema, when it has one — the view validates against it. */
  outputSchema?: unknown;
  /** True while the output is still streaming (partial JSON is shown as text, not parsed). */
  streaming?: boolean;
}
