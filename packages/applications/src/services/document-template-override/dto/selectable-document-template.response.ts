import { ApiProperty } from '@nestjs/swagger';

/** Where an entry of the allowed set comes from (AC-7). `catalog` = servable but bound by no tier. */
export type SelectableDocumentTemplateTier = 'department' | 'tenant' | 'catalog' | 'default';

export const SELECTABLE_DOCUMENT_TEMPLATE_TIERS: readonly SelectableDocumentTemplateTier[] = ['department', 'tenant', 'catalog', 'default'];

/** One template a caller may pick as the explicit choice for a consultation. */
export class SelectableDocumentTemplateResponse {
  @ApiProperty({ description: 'Document template slug — the value to send as `documentTemplateSlug`.', example: 'surg_soap_new_visit' })
  slug!: string;

  @ApiProperty({ description: 'Display name of the template.', type: String, nullable: true })
  name!: string | null;

  @ApiProperty({
    description:
      'The most specific tier offering it: `department` (bound to the effective department), `tenant` (bound at tenant tier), `catalog` (servable, unbound), `default` (the built-in SOAP note).',
    enum: SELECTABLE_DOCUMENT_TEMPLATE_TIERS,
  })
  tier!: SelectableDocumentTemplateTier;

  @ApiProperty({
    description: "Visit types the tier's bindings name it for (`''` = any visit type). Empty for `catalog` and `default`.",
    type: [String],
  })
  visitTypeKeys!: string[];

  @ApiProperty({ description: "True when this is the tenant's `isDefault` template." })
  isTenantDefault!: boolean;
}

/** The allowed set (AC-7), for one consultation or for the caller's tenant. */
export class SelectableDocumentTemplateListResponse {
  @ApiProperty({ type: [SelectableDocumentTemplateResponse], description: 'Ordered by tier (department, tenant, catalog, default), then name.' })
  data!: SelectableDocumentTemplateResponse[];

  @ApiProperty({ description: 'The department whose bindings were considered; null = tenant tier only.', type: String, nullable: true })
  departmentId!: string | null;

  @ApiProperty({ description: "The consultation's current sticky choice, if any; null for the tenant list.", type: String, nullable: true })
  overrideSlug!: string | null;
}
