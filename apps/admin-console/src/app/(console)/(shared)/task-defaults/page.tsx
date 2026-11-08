import type { Metadata } from 'next';
import { TaskDefaultsScreen } from '@/features/task-defaults/components/task-defaults-screen';

export const metadata: Metadata = { title: 'Task defaults' };

/**
 * TIER 20-29 (shared audience, TASK-1166): a platform admin with no working tenant edits the
 * platform defaults every tenant inherits; a tenant admin edits their own default over them.
 */
export default function TaskDefaultsPage() {
  return <TaskDefaultsScreen />;
}
