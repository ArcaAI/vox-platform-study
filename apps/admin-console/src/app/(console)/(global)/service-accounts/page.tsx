import type { Metadata } from 'next';
import { ServiceAccountsScreen } from '@/features/service-accounts/components/service-accounts-screen';

export const metadata: Metadata = {
  title: 'Service accounts',
};

/** TASK-1070 — service accounts (tier 10-19; the (global) layout 404s non-elevated sessions). */
export default function ServiceAccountsPage() {
  return <ServiceAccountsScreen />;
}
