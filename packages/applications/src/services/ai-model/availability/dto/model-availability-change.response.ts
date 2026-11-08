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

export class AvailabilityImpact {
  @ApiProperty({ description: 'Tenants whose plan loses the model.' }) tenantCount!: number;
  @ApiProperty({ description: 'Agents in those tenants bound to the model (selected or fallback).' }) agentCount!: number;
  @ApiProperty({ type: [AvailabilityImpactTenant] }) tenants!: AvailabilityImpactTenant[];
  @ApiProperty({ type: [AvailabilityImpactAgent] }) agents!: AvailabilityImpactAgent[];
}

/** TASK-1166 (AC-C6) — the result of a plan-limit change, or of its dry run. */
export class ModelAvailabilityChangeResponse {
  @ApiProperty() modelId!: string;
  @ApiProperty() slug!: string;
  @ApiProperty({ description: 'The plans the model is limited to after the change (empty = every tenant).', isArray: true, type: String })
  limitedToPlans!: string[];
  @ApiProperty({ isArray: true, type: String }) previousLimitedToPlans!: string[];
  @ApiProperty({ description: 'Plans that could use the model before and cannot after.', isArray: true, type: String }) losingPlans!: string[];
  @ApiProperty({ description: 'False for a dry run.' }) applied!: boolean;
  @ApiProperty({ description: 'The row version after the change (unchanged by a dry run).' }) version!: number;
  @ApiProperty({ type: AvailabilityImpact }) impact!: AvailabilityImpact;
}
