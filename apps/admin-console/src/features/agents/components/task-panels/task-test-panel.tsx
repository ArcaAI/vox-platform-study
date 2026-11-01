'use client';

/**
 * TASK-1114 W2 — STUB. L-AGENT-MEDIA replaces the bodies; the exported names and props are frozen
 * in `./types`. A TEXT_GENERATION agent renders nothing here — the studio owns that task's run.
 */
import type { StructuredOutputViewProps, TaskTestPanelProps } from './types';

export function TaskTestPanel({ agent }: TaskTestPanelProps) {
  if (agent.task === 'TEXT_GENERATION') return null;
  return <p className="text-muted-foreground text-sm">Testing this task in the studio is not available yet.</p>;
}

export function StructuredOutputView({ output }: StructuredOutputViewProps) {
  return <pre className="font-mono text-xs whitespace-pre-wrap">{typeof output === 'string' ? output : JSON.stringify(output, null, 2)}</pre>;
}
