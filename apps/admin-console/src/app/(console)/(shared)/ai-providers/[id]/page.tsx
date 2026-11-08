import type { Metadata } from 'next';
import { ProviderDetailScreen } from '@/features/ai-providers/components/provider-detail-screen';

export const metadata: Metadata = { title: 'Provider' };

/**
 * One provider (TASK-1166 AC-F5): Overview · Models · Runtime (types with a runtime only) ·
 * Activity · Settings. `id` is the provider's slug; a platform admin opening a TENANT endpoint adds
 * `?tenantId=`.
 */
export default async function ProviderDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tenantId?: string | string[]; tab?: string | string[] }>;
}) {
  const { id } = await params;
  const query = await searchParams;
  const tenantId = typeof query.tenantId === 'string' ? query.tenantId : undefined;
  const tab = typeof query.tab === 'string' ? query.tab : undefined;
  return <ProviderDetailScreen id={decodeURIComponent(id)} tenantId={tenantId} initialTab={tab} />;
}
