import type { ReviewClaim } from '../lib/review-claims';

/** The newest note of one consultation, read as claims. `noteId` is null when it has no note. */
export interface ConsultationReview {
  consultationId: string;
  noteId: string | null;
  claims: ReviewClaim[];
}
