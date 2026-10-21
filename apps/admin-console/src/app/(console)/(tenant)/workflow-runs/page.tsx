import type { Metadata } from 'next';
import { WorkflowRunsScreen } from '@/features/workflow-runs/components/workflow-runs-screen';

export const metadata: Metadata = { title: 'Workflow Runs' };

/**
 * Frame N — Workflow Runs list (tier 30-49).
 *
 * TASK-1080 F-05: deliberately NOT behind `console.workflowHarness.enabled` — the run history is
 * how a clinician or admin sees what a workflow did, whatever the harness tooling gate says.
 */
export default function WorkflowRunsPage() {
  return <WorkflowRunsScreen />;
}
