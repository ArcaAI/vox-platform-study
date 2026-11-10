import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { HOPE_SERVICE_LABEL, isHopeServiceId } from '@/features/ai-providers/api/hope-services';
import { HopeServiceDetail } from '@/features/ai-providers/components/detail/hope-service-detail';

export const metadata: Metadata = { title: 'HOPE service' };

/**
 * One HOPE service (TASK-1168 AC-13). In `(global)`, so the tier-10-19 layout answers not found to
 * anyone who is not a platform admin (AC-14, 404 over 403). The static `hope` segment sits one level
 * below `/ai-providers/[id]` in `(shared)`, so the two routes never match the same URL.
 */
export default async function HopeServicePage({
  params,
  searchParams,
}: {
  params: Promise<{ service: string }>;
  searchParams: Promise<{ tab?: string | string[] }>;
}) {
  const { service } = await params;
  const id = decodeURIComponent(service);
  // The worker has no page of its own: it is a card on Speech-to-text.
  if (id === 'stt-worker') redirect('/ai-providers/hope/stt');
  if (!isHopeServiceId(id) || !HOPE_SERVICE_LABEL[id]) notFound();
  const query = await searchParams;
  const tab = typeof query.tab === 'string' ? query.tab : undefined;
  return <HopeServiceDetail id={id} initialTab={tab} />;
}
