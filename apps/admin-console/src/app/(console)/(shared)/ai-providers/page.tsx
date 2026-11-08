import type { Metadata } from 'next';
import { ProvidersScreen } from '@/features/ai-providers/components/providers-screen';

export const metadata: Metadata = { title: 'Providers' };

/**
 * Providers (TASK-1166, D-1): the one list of every endpoint and vendor account that serves
 * inference. Tier 20-29: a platform admin sees the Built-in and Tenant endpoints tabs; a tenant admin
 * (or a platform admin acting as a tenant) sees Built-in and Your endpoints.
 */
export default function ProvidersPage() {
  return <ProvidersScreen />;
}
