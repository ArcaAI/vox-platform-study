import type { Metadata } from 'next';
import { PlatformCredentialsScreen } from '@/features/ai-providers/components/platform/platform-credentials-screen';

export const metadata: Metadata = { title: 'Platform credentials' };

/** Model weights and the deployment repository (TASK-1168 OD-6), tier 10-19. */
export default function PlatformCredentialsPage() {
  return <PlatformCredentialsScreen />;
}
