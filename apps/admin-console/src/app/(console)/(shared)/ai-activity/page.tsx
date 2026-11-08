import type { Metadata } from 'next';
import { AiActivityScreen } from '@/features/ai-activity/components/ai-activity-screen';

export const metadata: Metadata = { title: 'Inference activity' };

/**
 * TIER 20-29 (shared audience, TASK-1166 AC-F4): a platform admin with no working tenant reads
 * every tenant and may filter by one; a tenant admin reads their own tenant only. The filters live
 * in the URL, so `/ai-activity?tenant=<id>` is a shareable link (the Tenancy usage view uses it).
 */
export default function AiActivityPage() {
  return <AiActivityScreen />;
}
