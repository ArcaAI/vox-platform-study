import type { Metadata } from 'next';
import { PlatformCheckpointsScreen } from '@/features/tenant-checkpoints/components/platform-checkpoints-screen';

export const metadata: Metadata = { title: 'Checkpoints across tenants' };

/** Checkpoints across tenants (tier 10-19, platform admin only). */
export default function PlatformCheckpointsPage() {
  return <PlatformCheckpointsScreen />;
}
