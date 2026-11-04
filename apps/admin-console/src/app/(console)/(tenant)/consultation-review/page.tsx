import type { Metadata } from 'next';
import { ConsultationReviewScreen } from '@/features/consultation-review/components/consultation-review-screen';
import { WorkingTenantGate } from '@/shared/tenant-scope/working-tenant-gate';

export const metadata: Metadata = { title: 'Consultation Review' };

/**
 * Consultation review — click-to-source evidence (tier 30-49). It reads rows of one tenant's
 * consultation, so an elevated session must pick a working tenant first. Reached from the
 * "Review evidence" action on `/consultations/[id]`.
 */
export default async function ConsultationReviewPage({ searchParams }: { searchParams: Promise<{ consultationId?: string }> }) {
  const { consultationId } = await searchParams;
  return (
    <WorkingTenantGate title="Consultation review">
      <ConsultationReviewScreen consultationId={consultationId ?? ''} />
    </WorkingTenantGate>
  );
}
