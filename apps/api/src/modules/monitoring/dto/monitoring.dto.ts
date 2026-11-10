import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * Service health status enum
 */
export type ServiceStatus = 'healthy' | 'degraded' | 'down' | 'unknown';

/**
 * Single heartbeat record
 */
export class HeartbeatRecord {
  @ApiProperty({ description: 'Timestamp of heartbeat check' })
  timestamp: string;

  @ApiProperty({ enum: ['up', 'down'], description: 'Service status at check time' })
  status: 'up' | 'down';

  @ApiProperty({ description: 'Response time in milliseconds' })
  responseTime: number;

  @ApiPropertyOptional({
    description:
      'Version the service reported in its `/health` body (TASK-1170). Absent when the check failed, the body carried none, ' +
      'or the record predates TASK-1170.',
    example: '2.3.4',
  })
  version?: string;
}

/**
 * Service uptime information
 */
export class ServiceUptime {
  @ApiProperty({ enum: ['healthy', 'degraded', 'down', 'unknown'], description: 'Current service status' })
  status: ServiceStatus;

  @ApiProperty({ description: 'Uptime percentage (0-100)' })
  uptime: number;

  @ApiProperty({ description: 'Latest response time in milliseconds' })
  responseTime: number;

  @ApiProperty({ description: 'Last health check timestamp (ISO)' })
  lastCheck: string;

  @ApiProperty({ type: [HeartbeatRecord], description: 'Recent heartbeat history' })
  heartbeats: HeartbeatRecord[];
}

/**
 * Response for GET /monitoring/uptime
 */
export class UptimeResponse {
  @ApiProperty({ description: 'Service uptime data by service name' })
  services: Record<string, ServiceUptime>;

  @ApiProperty({ description: 'Response timestamp (ISO)' })
  refreshedAt: string;
}

/**
 * Service session counts
 */
export class ServiceSessionCount {
  @ApiProperty({ description: 'Active session count' })
  active: number;
}

/**
 * Response for GET /monitoring/sessions
 */
export class SessionsResponse {
  @ApiProperty({ description: 'Session counts per service (text, stt, nlp, guardrail, harness)' })
  services: {
    text: ServiceSessionCount;
    stt: ServiceSessionCount;
    nlp: ServiceSessionCount;
    guardrail: ServiceSessionCount;
    harness: ServiceSessionCount;
  };

  @ApiProperty({ description: 'Total unique users with sessions' })
  totalUsers: number;

  @ApiProperty({ description: 'Response timestamp (ISO)' })
  refreshedAt: string;
}
