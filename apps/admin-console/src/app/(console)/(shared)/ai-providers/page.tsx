import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { ProvidersScreen } from '@/features/ai-providers/components/providers-screen';

export const metadata: Metadata = { title: 'Providers' };

/**
 * Providers (TASK-1166, D-1): the one list of every endpoint and vendor account that serves
 * inference. Tier 20-29: a platform admin sees the Built-in (with HOPE services) and Tenant providers
 * tabs; a tenant admin (or a platform admin acting as a tenant) sees Built-in and Your providers.
 *
 * TASK-1168 (OD-6): the Platform services tab moved to `/platform-credentials`; an old
 * `?tab=platform-services` link lands there for one release (delete this branch in the release after
 * the one that ships TASK-1168).
 */
export default async function ProvidersPage({ searchParams }: { searchParams: Promise<{ tab?: string | string[] }> }) {
  const { tab } = await searchParams;
  if (tab === 'platform-services') redirect('/platform-credentials');
  return <ProvidersScreen />;
}
