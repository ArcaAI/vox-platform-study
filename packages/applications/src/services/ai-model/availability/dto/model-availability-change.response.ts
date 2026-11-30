import { ApiProperty } from '@nestjs/swagger';

export class AvailabilityImpactTenant {
  @ApiProperty() id!: string;
  @ApiProperty({ nullable: true }) name!: string | null;
  @ApiProperty() plan!: string;
}

export class AvailabilityImpactAgent {
  @ApiProperty() tenantId!: string;
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
}

/** TASK-1188 J5 — a workflow definition bound to the model (by `modelSlug`, or through an agent bound to it). */
export class AvailabilityImpactWorkflow {
  @ApiProperty() tenantId!: string;
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
}

export class AvailabilityImpact {
  @ApiProperty({ description: 'Tenants that lose the model (allowed before the change, not after).' }) tenantCount!: number;
  @ApiProperty({ description: 'Agents in those tenants whose selected model is the model.' }) agentCount!: number;
  @ApiProperty({ description: 'TASK-1188 J5 — workflow definitions in those tenants bound to the model.' }) workflowCount!: number;
  @ApiProperty({ type: [AvailabilityImpactTenant] }) tenants!: AvailabilityImpactTenant[];
  @ApiProperty({ type: [AvailabilityImpactAgent] }) agents!: AvailabilityImpactAgent[];
  @ApiProperty({ type: [AvailabilityImpactWorkflow] }) workflows!: AvailabilityImpactWorkflow[];
}

/** TASK-1166 (AC-C6) — the result of a plan-limit change, or of its dry run. */
export class ModelAvailabilityChangeResponse {
  @ApiProperty() modelId!: string;
  @ApiProperty() slug!: string;
  @ApiProperty({ description: 'The plans the model is limited to after the change (empty = every tenant).', isArray: true, type: String })
  limitedToPlans!: string[];
  @ApiProperty({ isArray: true, type: String }) previousLimitedToPlans!: string[];
  @ApiProperty({ description: 'Plans that could use the model before and cannot after.', isArray: true, type: String }) losingPlans!: string[];
  @ApiProperty({
    description: 'TASK-1188 C-3 — the tenants the model is published to after the change (empty = every tenant).',
    isArray: true,
    type: String,
  })
  limitedToTenants!: string[];
  @ApiProperty({ isArray: true, type: String }) previousLimitedToTenants!: string[];
  @ApiProperty({ description: 'False for a dry run.' }) applied!: boolean;
  @ApiProperty({ description: 'The row version after the change (unchanged by a dry run).' }) version!: number;
  @ApiProperty({ type: AvailabilityImpact }) impact!: AvailabilityImpact;
}

export class ConnectionAvailabilityModel {
  @ApiProperty() id!: string;
  @ApiProperty() slug!: string;
}

/** TASK-1188 C-3 — the result of a SYSTEM connection's publish-scope change, or of its dry run. */
export class ConnectionAvailabilityChangeResponse {
  @ApiProperty() connectionId!: string;
  @ApiProperty() service!: string;
  @ApiProperty() provider!: string;
  @ApiProperty() slug!: string;
  @ApiProperty({ description: 'The tenants the connection is published to after the change (empty = every tenant).', isArray: true, type: String })
  limitedToTenants!: string[];
  @ApiProperty({ isArray: true, type: String }) previousLimitedToTenants!: string[];
  @ApiProperty({ description: 'The built-in models served on the connection, which the change applies to.', type: [ConnectionAvailabilityModel] })
  models!: ConnectionAvailabilityModel[];
  @ApiProperty({ description: 'False for a dry run.' }) applied!: boolean;
  @ApiProperty({ description: 'The row version after the change (unchanged by a dry run).' }) version!: number;
  @ApiProperty({ type: AvailabilityImpact }) impact!: AvailabilityImpact;
}
