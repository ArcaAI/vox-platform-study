'use client';

import { PageHeader } from '@/shared/page/page-header';
import { ScreenTemplate } from '@/shared/page/screen-template';
import { BulkRunsSection } from './bulk-runs-section';
import { RecoverySection } from './recovery-section';

/**
 * Checkpoints across tenants (/tenant-checkpoints, platform admin only): start a checkpoint of
 * every tenant, and recover tenants from archives left in storage. The routes name no tenant;
 * the gateway answers 403 PLATFORM_ADMIN_REQUIRED to anyone else.
 */
export function PlatformCheckpointsScreen() {
  return (
    <ScreenTemplate
      header={<PageHeader title="Checkpoints across tenants" meta={<span>Runs for every tenant, and recovery of deleted tenants</span>} />}
    >
      <div className="flex flex-col gap-8">
        <BulkRunsSection />
        <RecoverySection />
      </div>
    </ScreenTemplate>
  );
}
