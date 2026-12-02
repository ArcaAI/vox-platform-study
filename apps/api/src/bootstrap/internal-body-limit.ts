import { createRequire } from 'node:module';
import type { INestApplication } from '@nestjs/common';

import { API_GLOBAL_PREFIX } from '../global-prefix.config';

/** Express' default JSON limit is 100 kB; a 100-row guardrail evaluation batch can exceed it. */
export const INTERNAL_BATCH_BODY_LIMIT = '2mb';

export const GUARDRAIL_EVALUATIONS_BODY_LIMIT_PATH = `/${API_GLOBAL_PREFIX}/internal/guardrail/evaluations`;

/**
 * TASK-1184 (lab E-17 T1): the batch STT result (`PATCH internal/stt/jobs/:id/complete`) carries the
 * whole transcript with segments — ~45 kB per 10 min of speech, so past ~25 min it exceeded the
 * 100 kB default and the job FAILED with 413. Batch audio is capped at 60 min; 2 MB covers it with room.
 */
export const STT_JOBS_BODY_LIMIT_PATH = `/${API_GLOBAL_PREFIX}/internal/stt/jobs`;
const STT_JOB_COMPLETE_SUBPATH = /^\/[^/]+\/complete\/?$/;

type JsonParserFactory = (options: { limit: string; verify: (req: unknown, res: unknown, buf: Buffer) => void }) => never;

/**
 * Raises the JSON body limit for the internal guardrail evaluation drain and the batch STT job
 * completion ONLY. The parser is mounted
 * on the route path ahead of Nest's own (registered at `init()`); body-parser skips a request whose
 * body is already parsed, so every other route keeps the framework default.
 */
export function applyInternalBodyLimits(app: INestApplication): void {
  const expressJson = createRequire(require.resolve('@nestjs/platform-express'))('express').json as JsonParserFactory;
  const parser = expressJson({
    limit: INTERNAL_BATCH_BODY_LIMIT,
    // Nest's `rawBody: true` capture, repeated because this parser consumes the stream first.
    verify: (req, _res, buf) => {
      if (Buffer.isBuffer(buf)) (req as { rawBody?: Buffer }).rawBody = buf;
    },
  });
  // Nest skips registering its own JSON parser when a middleware NAMED `jsonParser` is already in the
  // stack (body-parser's function name) — wrapping it keeps the default parser for every other route.
  const run = parser as unknown as (a: unknown, b: unknown, c: unknown) => void;
  app.use(GUARDRAIL_EVALUATIONS_BODY_LIMIT_PATH, (req: unknown, res: unknown, next: unknown) => run(req, res, next));
  // Mounted on the jobs prefix; only `PATCH /:id/complete` gets the larger limit, the other job routes
  // (start / progress / fail) fall through to the framework default.
  app.use(STT_JOBS_BODY_LIMIT_PATH, (req: { method?: string; path?: string }, res: unknown, next: () => void) => {
    if (req.method === 'PATCH' && STT_JOB_COMPLETE_SUBPATH.test(req.path ?? '')) return run(req, res, next);
    return next();
  });
}
