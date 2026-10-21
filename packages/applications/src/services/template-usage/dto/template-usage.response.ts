import { ApiProperty } from '@nestjs/swagger';

/** TASK-1081 — one agent VERSION row that references the queried template. */
export class TemplateUsageAgentResponse {
  @ApiProperty({ description: 'The agent lineage slug.', example: 'soap-scribe' })
  slug: string;

  @ApiProperty({ description: 'The agent version number.', example: 2 })
  versionNumber: number;

  @ApiProperty({ description: 'Lifecycle status of that version.', enum: ['DRAFT', 'VALIDATED', 'PUBLISHED', 'DEPRECATED'], example: 'PUBLISHED' })
  status: string;
}

/** TASK-1081 — one workflow definition VERSION row that references the queried template. */
export class TemplateUsageWorkflowResponse {
  @ApiProperty({ description: 'The workflow definition version id — what Workflow Studio addresses (`/workflow-studio/:id`).' })
  id: string;

  @ApiProperty({ description: 'The workflow lineage slug.', example: 'general-medicine-intake' })
  slug: string;

  @ApiProperty({ description: 'The workflow version number.', example: 4 })
  versionNumber: number;
}

/** TASK-1081 — one department whose prompt slots point at the queried prompt template. */
export class TemplateUsageDepartmentResponse {
  @ApiProperty({ description: 'The department id.' })
  id: string;

  @ApiProperty({ description: 'The department name (its code when it has no name).', example: 'Cardiology' })
  name: string;

  @ApiProperty({
    description:
      'Which slot(s) of the department point at the template: `preSummary`, `newPatient`, `revisit`, `dnaWritingStyle`, or `default` ' +
      '(the department this template is itself the default for).',
    type: [String],
    example: ['revisit'],
  })
  slots: string[];
}

/** TASK-1081 — `GET admin/prompt-templates/:id/usage`, where-used half (merged beside the run statistics). */
export class PromptTemplateWhereUsedResponse {
  @ApiProperty({
    description:
      'How many distinct things depend on this template: agent lineages + workflow lineages + departments. ' +
      'Versions of one agent or workflow count once.',
    example: 3,
  })
  count: number;

  @ApiProperty({
    type: [TemplateUsageAgentResponse],
    description: 'Agent versions (any non-deleted status) that bind the template, directly or as a composite fragment.',
  })
  agents: TemplateUsageAgentResponse[];

  @ApiProperty({
    type: [TemplateUsageWorkflowResponse],
    description: 'Workflow versions (any non-deleted status) whose graph pins the template on a node, delegate or policy.',
  })
  workflows: TemplateUsageWorkflowResponse[];

  @ApiProperty({ type: [TemplateUsageDepartmentResponse], description: 'Departments whose prompt slots point at the template.' })
  departments: TemplateUsageDepartmentResponse[];
}

/** TASK-1081 — `GET admin/document-templates/:id/usage`. */
export class DocumentTemplateUsageResponse {
  @ApiProperty({
    description:
      'How many distinct things depend on this template: agent lineages + workflow lineages, plus one when it is the tenant default. ' +
      'Versions of one agent or workflow count once.',
    example: 2,
  })
  count: number;

  @ApiProperty({ description: 'True when generation falls back to this template because a node/agent names none.' })
  isTenantDefault: boolean;

  @ApiProperty({ type: [TemplateUsageAgentResponse], description: 'Agent versions whose `instruction.documentTemplate.slug` names the template.' })
  agents: TemplateUsageAgentResponse[];

  @ApiProperty({
    type: [TemplateUsageWorkflowResponse],
    description: 'Workflow versions with a node bound to the template by `documentTemplateId` or `documentTemplateSlug`.',
  })
  workflows: TemplateUsageWorkflowResponse[];
}
