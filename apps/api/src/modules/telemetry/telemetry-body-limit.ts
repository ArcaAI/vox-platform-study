import { createRequire } from 'node:module';
import type { INestApplication } from '@nestjs/common';

import { API_GLOBAL_PREFIX } from '../../global-prefix.config';
import { TELEMETRY_MAX_BODY_BYTES } from './telemetry-ingest.service';

/** Both ingest routes (`…/traces`, `…/logs`) sit under this prefix. */
export const TELEMETRY_BODY_LIMIT_PATH = `/${API_GLOBAL_PREFIX}/telemetry/v1`;

type JsonParserFactory = (options: { limit: number; verify: (req: unknown, res: unknown, buf: Buffer) => void }) => never;

/**
 * Raises the JSON body limit to 256 KiB on the telemetry ingest routes ONLY — an OTLP batch
 * routinely exceeds Express' 100 kB default. Mounted on the path ahead of Nest's own parser
 * (registered at `init()`); body-parser skips a request whose body is already parsed, so every
 * other route keeps the framework default. Same mechanism as `applyInternalBodyLimits`.
 */
export function applyTelemetryBodyLimit(app: INestApplication): void {
  const expressJson = createRequire(require.resolve('@nestjs/platform-express'))('express').json as JsonParserFactory;
  const parser = expressJson({
    limit: TELEMETRY_MAX_BODY_BYTES,
    // Nest's `rawBody: true` capture, repeated because this parser consumes the stream first.
    verify: (req, _res, buf) => {
      if (Buffer.isBuffer(buf)) (req as { rawBody?: Buffer }).rawBody = buf;
    },
  });
  // Wrapped so Nest does not see a middleware named `jsonParser` and skip registering its own.
  app.use(TELEMETRY_BODY_LIMIT_PATH, (req: unknown, res: unknown, next: unknown) =>
    (parser as unknown as (a: unknown, b: unknown, c: unknown) => void)(req, res, next),
  );
}
