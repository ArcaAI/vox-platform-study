import { ApiProperty } from '@nestjs/swagger';
import type { TierResolvedFrom, TierResolvedVia } from '../../personalization/contracts';

const RESOLVED_FROM: readonly TierResolvedFrom[] = ['explicit', 'doctor', 'department', 'tenant', 'default', 'none'];
const RESOLVED_VIA: readonly TierResolvedVia[] = ['choice', 'binding', 'workflow', 'tenant-default', 'builtin', 'profile'];

/** `GET consultations/:id/document-template` — which template a write would use now, and why (AC-14, AC-4). */
export class ConsultationDocumentTemplateResponse {
  @ApiProperty({ description: 'Resolved template slug.', example: 'surg_soap_new_visit' })
  slug!: string;

  @ApiProperty({ type: String, nullable: true })
  name!: string | null;

  @ApiProperty({ description: 'Pinned version served; null for the built-in default.', type: Number, nullable: true })
  versionNumber!: number | null;

  @ApiProperty({ description: 'Immutable version id stamped on generated notes; null for the built-in default.', type: String, nullable: true })
  documentTemplateVersionId!: string | null;

  @ApiProperty({ enum: RESOLVED_FROM, description: 'The tier that supplied it.' })
  resolvedFrom!: TierResolvedFrom;

  @ApiProperty({ enum: RESOLVED_VIA, description: 'How that tier supplied it.' })
  resolvedVia!: TierResolvedVia;

  @ApiProperty({ description: "The binding's visit type that matched (`''` = any); null for non-binding sources.", type: String, nullable: true })
  matchedVisitTypeKey!: string | null;

  @ApiProperty({ description: "The consultation's effective visit type.", example: 'new-visit' })
  visitTypeKey!: string;

  @ApiProperty({ description: 'The sticky explicit choice, even when it no longer resolves.', type: String, nullable: true })
  overrideSlug!: string | null;

  @ApiProperty({ description: 'Whether conformance is enforced for this source (AC-6).' })
  enforced!: boolean;
}

/**
 * `GET consultations/:id/writing-style` — provenance and booleans ONLY (AC-14). The style text and
 * redaction rules are PHI-derived and never leave the gateway through a read route.
 */
export class ConsultationWritingStyleResponse {
  @ApiProperty({ enum: RESOLVED_FROM, description: '`none` = nothing applies (no profile, or both gates off).' })
  resolvedFrom!: TierResolvedFrom;

  @ApiProperty({ enum: ['doctor', 'house'], type: String, nullable: true })
  profileKind!: 'doctor' | 'house' | null;

  @ApiProperty({ type: String, nullable: true })
  profileId!: string | null;

  @ApiProperty({ description: "True when the profile's style text would be applied (style gate on and text present)." })
  styleApplied!: boolean;

  @ApiProperty({ description: "True when the profile's redaction rules would be applied (redaction gate on and rules present)." })
  rulesApplied!: boolean;
}
