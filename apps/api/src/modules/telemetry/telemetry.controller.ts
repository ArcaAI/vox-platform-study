import { Controller, HttpCode, HttpStatus, Inject, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { Authorize, RequiredScopes, RequiredSvcScopes } from '../../decorators';
import { TELEMETRY_MAX_BODY_BYTES, TelemetryIngestService, type TelemetryIngestRequest, type TelemetrySignal } from './telemetry-ingest.service';

type IngestHttpRequest = Pick<Request, 'headers' | 'body'> & { rawBody?: Buffer };

/** The request facts the service decides on. The byte length is the RAW body's, as received. */
function ingestRequestOf(req: IngestHttpRequest): TelemetryIngestRequest {
  const contentLength = Number(req.headers['content-length']);
  return {
    contentType: req.headers['content-type'],
    byteLength: req.rawBody?.length ?? (Number.isFinite(contentLength) ? contentLength : 0),
    body: req.body as unknown,
  };
}

const OTLP_BODY_SCHEMA = {
  type: 'object' as const,
  description: 'An OTLP/HTTP JSON export request (`ExportTraceServiceRequest` / `ExportLogsServiceRequest`).',
  additionalProperties: true,
};

const INGEST_DESCRIPTION = (signal: TelemetrySignal, listKey: string) =>
  `Accepts an OTLP/HTTP **JSON** export of ${signal} from a HOPE SDK and relays it to the platform collector. ` +
  `The gateway sets \`hope.tenant_id\` (the caller's tenant) and \`hope.credential_class\` on every \`${listKey}\` ` +
  'resource, replacing any value the client supplied. The body is limited to ' +
  `${TELEMETRY_MAX_BODY_BYTES / 1024} KiB.\n\n` +
  'The answer is `202 {}` whether the batch was forwarded or dropped: telemetry never fails the client, so an ' +
  'unconfigured, failing or slow collector drops the batch rather than returning an error.';

/**
 * SDK telemetry ingest — the browser SDK's OTLP exporter target.
 *
 * Every credential class may ship its own telemetry, so the class-level `@Authorize()` is bare
 * (any authenticated principal) and both machine scopes are declared. Throttled by the default
 * tier like every other route.
 */
@ApiBearerAuth()
@ApiTags('telemetry')
@Controller('telemetry')
@Authorize()
@RequiredScopes('telemetry:write')
@RequiredSvcScopes('svc:telemetry:write')
export class TelemetryController {
  constructor(@Inject(TelemetryIngestService) private readonly telemetry: TelemetryIngestService) {}

  @Post('v1/traces')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Export SDK traces (OTLP/HTTP JSON)', description: INGEST_DESCRIPTION('traces', 'resourceSpans') })
  @ApiBody({ schema: OTLP_BODY_SCHEMA })
  @ApiResponse({ status: 202, description: 'Accepted — forwarded to the collector, or dropped when none is configured or it failed.' })
  @ApiResponse({ status: 400, description: 'The body is not an OTLP export request (`resourceSpans` is not an array of objects).' })
  @ApiResponse({ status: 401, description: 'Not authenticated.' })
  @ApiResponse({ status: 403, description: 'An API key without `telemetry:write`, or a service account without `svc:telemetry:write`.' })
  @ApiResponse({ status: 413, description: `The body exceeds ${TELEMETRY_MAX_BODY_BYTES / 1024} KiB.` })
  @ApiResponse({ status: 415, description: 'Not `application/json` — OTLP protobuf is not accepted.' })
  @ApiResponse({ status: 429, description: 'Rate limited.' })
  async traces(@Req() req: IngestHttpRequest): Promise<Record<string, never>> {
    await this.telemetry.ingest('traces', ingestRequestOf(req));
    return {};
  }

  @Post('v1/logs')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Export SDK logs (OTLP/HTTP JSON)', description: INGEST_DESCRIPTION('logs', 'resourceLogs') })
  @ApiBody({ schema: OTLP_BODY_SCHEMA })
  @ApiResponse({ status: 202, description: 'Accepted — forwarded to the collector, or dropped when none is configured or it failed.' })
  @ApiResponse({ status: 400, description: 'The body is not an OTLP export request (`resourceLogs` is not an array of objects).' })
  @ApiResponse({ status: 401, description: 'Not authenticated.' })
  @ApiResponse({ status: 403, description: 'An API key without `telemetry:write`, or a service account without `svc:telemetry:write`.' })
  @ApiResponse({ status: 413, description: `The body exceeds ${TELEMETRY_MAX_BODY_BYTES / 1024} KiB.` })
  @ApiResponse({ status: 415, description: 'Not `application/json` — OTLP protobuf is not accepted.' })
  @ApiResponse({ status: 429, description: 'Rate limited.' })
  async logs(@Req() req: IngestHttpRequest): Promise<Record<string, never>> {
    await this.telemetry.ingest('logs', ingestRequestOf(req));
    return {};
  }
}
