import type { Metadata } from 'next';
import { InferenceEnginesScreen } from '@/features/inference-engines/components/inference-engines-screen';

export const metadata: Metadata = { title: 'Inference engines' };

/** Inference engines (tier 10-19, platform-admin only — TASK-1188 OD-7): the registered engines, read-only. */
export default function InferenceEnginesPage() {
  return <InferenceEnginesScreen />;
}
