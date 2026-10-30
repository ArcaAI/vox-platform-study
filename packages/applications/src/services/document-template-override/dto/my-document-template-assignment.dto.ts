import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsNotEmpty, IsOptional, IsString, Matches, MaxLength } from 'class-validator';

/** The 36-character hyphenated hex id every platform row carries (UUIDv7 included). */
const PLATFORM_ID_PATTERN = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/**
 * Query of every `users/me/document-template-assignments` route.
 *
 * `clinicianUserId` is for MACHINE callers only: a service account must name the clinician it acts
 * for, an API key may name only its bound human (unless that human administers the tenant). A
 * human caller acts as themselves.
 */
export class MyDocumentTemplateAssignmentQuery {
  @ApiPropertyOptional({
    description:
      "The department of the binding. Absent = the doctor's general binding (every department without its own). Must be one of the doctor's departments.",
  })
  @IsOptional()
  @IsString()
  @Matches(PLATFORM_ID_PATTERN, { message: 'departmentId must be a 36-character hyphenated hex id' })
  departmentId?: string;

  @ApiPropertyOptional({
    description:
      'Machine callers: the clinician the binding belongs to. Required for a service account; an API key may name only its bound user unless that user is a tenant or super administrator.',
  })
  @IsOptional()
  @IsString()
  @Matches(PLATFORM_ID_PATTERN, { message: 'clinicianUserId must be a 36-character hyphenated hex user id' })
  clinicianUserId?: string;
}

/** `PUT users/me/document-template-assignments/:visitTypeKey` body. */
export class PutMyDocumentTemplateAssignmentRequest {
  @ApiProperty({ description: 'Slug of a servable document template of this tenant.', example: 'surg_soap_new_visit' })
  @IsString()
  @IsNotEmpty()
  // A REFERENCE to an existing template, not a new slug: existence and servability are checked by the
  // service (400 DOCUMENT_TEMPLATE_NOT_SERVABLE). Seeded tenants hold hyphenated slugs.
  @MaxLength(128)
  documentTemplateSlug!: string;
}

/** One of the clinician's own DOCTOR-tier bindings. */
export class MyDocumentTemplateAssignmentResponse {
  @ApiProperty()
  id!: string;

  @ApiProperty({ description: 'The clinician the binding belongs to.' })
  clinicianUserId!: string;

  @ApiProperty({ description: "null = the doctor's general binding.", type: String, nullable: true })
  departmentId!: string | null;

  @ApiProperty({ description: "`''` = any visit type; otherwise `new-visit` | `revisit`. The path spells `''` as `any`.", example: 'new-visit' })
  visitTypeKey!: string;

  @ApiProperty({ example: 'surg_soap_new_visit' })
  documentTemplateSlug!: string;

  @ApiProperty({ description: 'OCC version — send it back as `If-Match: "<version>"` on PUT and DELETE.' })
  version!: number;

  @ApiProperty()
  createdAt!: string;

  @ApiProperty()
  updatedAt!: string;
}
