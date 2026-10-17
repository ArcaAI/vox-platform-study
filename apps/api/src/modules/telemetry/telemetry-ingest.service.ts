import { BadRequestException, Inject, Injectable, Logger, PayloadTooLargeException, UnsupportedMediaTypeException } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { IConfigService } from '@arcaai/applications';

/** The two OTLP signals the browser SDK exports. */
export type TelemetrySignal = 'traces' | 'logs';

/** The largest OTLP/HTTP JSON body the relay accepts. Also the body-parser limit on these routes. */
export const TELEMETRY_MAX_BODY_BYTES = 256 * 1024;

/**
 * How long the relay waits for the collector. Telemetry is never on a caller's critical path, so a
 * slow collector costs the caller this much at most and then the batch is dropped.
 */
export const TELEMETRY_FORWARD_TIMEOUT_MS = 5_000;

/** The resource attributes the gateway owns. A client-supplied value for either is discarded. */
export const TENANT_ATTRIBUTE = 'hope.tenant_id';
export const CREDENTIAL_CLASS_ATTRIBUTE = 'hope.credential_class';

/** The facts of one ingest request the service decides on. */
export interface TelemetryIngestRequest {
  /** The request's `Content-Type` header, verbatim. */
  contentType: string | undefined;
  /** The size of the body as received (the raw bytes, not the re-serialised JSON). */
  byteLength: number;
  /** The parsed JSON body. */
  body: unknown;
}

export type TelemetryIngestResult = { outcome: 'forwarded' } | { outcome: 'dropped'; reason: 'collector-unset' | 'collector-error' };

/** OTLP JSON: the resource list key per signal. */
const RESOURCE_LIST_KEY: Record<TelemetrySignal, 'resourceSpans' | 'resourceLogs'> = {
  traces: 'resourceSpans',
  logs: 'resourceLogs',
};

const GATEWAY_OWNED = new Set([TENANT_ATTRIBUTE, CREDENTIAL_CLASS_ATTRIBUTE]);

type OtlpAttribute = { key?: unknown; value?: unknown };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isJsonContentType(contentType: string | undefined): boolean {
  const mediaType = contentType?.split(';')[0]?.trim().toLowerCase();
  return mediaType === 'application/json';
}

const stringAttribute = (key: string, value: string) => ({ key, value: { stringValue: value } });

/**
 * Relays the browser SDK's OTLP/HTTP JSON exports to the platform collector.
 *
 * The gateway, not the client, says whose telemetry this is: every resource entry gets the
 * caller's `hope.tenant_id` (from the authenticated context) and `hope.credential_class`, and any
 * value the client put there itself is removed first. Everything else in the export is passed
 * through untouched.
 *
 * Telemetry never fails the client. With `OTEL_COLLECTOR_HTTP_URL` unset the batch is dropped;
 * a collector that errors, refuses or does not answer within the timeout is logged as a warning
 * and the batch is dropped. Only a request the relay itself cannot accept (wrong media type, too
 * large, not an OTLP export) is refused, and that is decided before the collector is considered.
 */
@Injectable()
export class TelemetryIngestService {
  private readonly logger = new Logger(TelemetryIngestService.name);

  constructor(
    @Inject(IConfigService) private readonly config: IConfigService,
    private readonly cls: ClsService,
  ) {}

  async ingest(signal: TelemetrySignal, request: TelemetryIngestRequest): Promise<TelemetryIngestResult> {
    if (!isJsonContentType(request.contentType)) {
      throw new UnsupportedMediaTypeException('Telemetry ingest accepts OTLP/HTTP JSON only (Content-Type: application/json).');
    }
    if (request.byteLength > TELEMETRY_MAX_BODY_BYTES) {
      throw new PayloadTooLargeException(`Telemetry ingest accepts at most ${TELEMETRY_MAX_BODY_BYTES} bytes per request.`);
    }
    const payload = this.stamp(signal, request.body);

    const base = this.config.getConfigValue('OTEL_COLLECTOR_HTTP_URL');
    if (!base) return { outcome: 'dropped', reason: 'collector-unset' };

    const url = `${base.replace(/\/+$/, '')}/v1/${signal}`;
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(TELEMETRY_FORWARD_TIMEOUT_MS),
      });
      if (!response.ok) {
        this.logger.warn({ message: 'telemetry.forward_rejected', signal, status: response.status });
        return { outcome: 'dropped', reason: 'collector-error' };
      }
      return { outcome: 'forwarded' };
    } catch (error) {
      this.logger.warn({ message: 'telemetry.forward_failed', signal, errorType: error instanceof Error ? error.name : typeof error });
      return { outcome: 'dropped', reason: 'collector-error' };
    }
  }

  /** Validates the export's shape and replaces the gateway-owned resource attributes on every entry. */
  private stamp(signal: TelemetrySignal, body: unknown): Record<string, unknown> {
    if (!isRecord(body)) throw new BadRequestException('Telemetry ingest expects an OTLP export request object.');
    const listKey = RESOURCE_LIST_KEY[signal];
    const entries = body[listKey];
    if (entries === undefined) return body;
    if (!Array.isArray(entries)) throw new BadRequestException(`\`${listKey}\` must be an array.`);

    const tenantId = this.cls.get<string | undefined>('tenantId');
    const credentialClass = this.cls.get<string | undefined>('credentialClass');
    const owned = [
      ...(tenantId ? [stringAttribute(TENANT_ATTRIBUTE, tenantId)] : []),
      ...(credentialClass ? [stringAttribute(CREDENTIAL_CLASS_ATTRIBUTE, credentialClass)] : []),
    ];

    const stamped = entries.map((entry: unknown, i: number) => {
      if (!isRecord(entry)) throw new BadRequestException(`\`${listKey}[${i}]\` must be an object.`);
      const resource = entry.resource === undefined ? {} : entry.resource;
      if (!isRecord(resource)) throw new BadRequestException(`\`${listKey}[${i}].resource\` must be an object.`);
      const attributes = resource.attributes === undefined ? [] : resource.attributes;
      if (!Array.isArray(attributes)) throw new BadRequestException(`\`${listKey}[${i}].resource.attributes\` must be an array.`);

      const kept = (attributes as OtlpAttribute[]).filter((attr) => !(isRecord(attr) && typeof attr.key === 'string' && GATEWAY_OWNED.has(attr.key)));
      return { ...entry, resource: { ...resource, attributes: [...kept, ...owned] } };
    });
    return { ...body, [listKey]: stamped };
  }
}
