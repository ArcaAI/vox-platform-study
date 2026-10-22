import { ApiProperty } from '@nestjs/swagger';
import { AgentTask, PipelinePolicyScope } from '@arcaai/domains';

/** TASK-1094 M11 (OD-1) — the outcome of archiving or restoring one agent lineage (slug). */
export class AgentArchiveResponse {
  @ApiProperty() slug!: string;
  @ApiProperty({ description: 'true after archive, false after restore.' }) archived!: boolean;
  @ApiProperty({ description: 'How many version rows of the lineage changed state.' }) versionCount!: number;
}

/** One assignment row that keeps a lineage from being archived. */
export class AgentArchiveAssignmentBlocker {
  @ApiProperty({ enum: PipelinePolicyScope }) scope!: PipelinePolicyScope;
  @ApiProperty({ type: String, nullable: true }) scopeId!: string | null;
  @ApiProperty({ enum: AgentTask }) task!: AgentTask;
  @ApiProperty({ type: String, nullable: true }) selectorKey!: string | null;
}

/** One PUBLISHED workflow version that references the lineage in a `core.agent` node. */
export class AgentArchiveWorkflowBlocker {
  @ApiProperty() slug!: string;
  @ApiProperty() versionNumber!: number;
}

/** The `blockers` field of the 409 `AGENT_IN_USE` body. */
export class AgentArchiveBlockers {
  @ApiProperty({ type: [AgentArchiveAssignmentBlocker] }) assignments!: AgentArchiveAssignmentBlocker[];
  @ApiProperty({ type: [AgentArchiveWorkflowBlocker] }) workflows!: AgentArchiveWorkflowBlocker[];
}
