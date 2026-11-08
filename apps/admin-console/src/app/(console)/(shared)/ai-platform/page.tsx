import type { Metadata } from 'next';
import { AiPlatformOverviewScreen } from '@/features/ai-platform-overview/components/ai-platform-overview-screen';

export const metadata: Metadata = { title: 'AI Platform' };

/**
 * `/ai-platform` — the AI Platform Overview (TASK-1166). It replaces the redirect to `/ai-providers`
 * that TASK-862 left here. The page sits in `(shared)` so a tenant admin following an old link is
 * forwarded to `/ai-providers` by the screen rather than `notFound()`-ed by the `(global)` layout.
 */
export default function AiPlatformPage() {
  return <AiPlatformOverviewScreen />;
}
