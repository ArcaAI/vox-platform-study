/**
 * Prisma's own `warn` / `error` events, as contract lines (TASK-1180 L-1).
 *
 * `@arcaai/database` emits them as EVENTS (`log: [{ emit: 'event', … }]`) and
 * forwards each to whatever sink is registered under this global-registry
 * symbol — the same decoupling `Symbol.for('hope.failureLogContext')` gives
 * the failure line, so neither package imports the other. Before this, the
 * client wrote `prisma:query …` plain text to stdout in development (80% of
 * the gateway's lines on the dev cluster) and `prisma:error …` everywhere.
 *
 * The event's `message` can carry the generated query or an argument value
 * (a validation error quotes what it rejected), so only its FIRST line is
 * kept, and that is capped: the full error reaches the layer that catches the
 * thrown one, which logs it once (`log-line-contract.md` §4.1, §4.6).
 */

export const PRISMA_LOG_SINK = Symbol.for('hope.prismaLogSink');

/** The shape `@arcaai/database` calls. */
export type PrismaLogSink = (level: 'warn' | 'error', event: { message?: unknown; target?: unknown }) => void;

interface SinkLogger {
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}

const MAX_DETAIL_CHARS = 200;

/** The first line of a Prisma event message, capped. */
export function prismaEventDetail(message: unknown): string | undefined {
  if (typeof message !== 'string' || message.length === 0) return undefined;
  const firstLine = message.split('\n', 1)[0].trim();
  return firstLine.length > MAX_DETAIL_CHARS ? `${firstLine.slice(0, MAX_DETAIL_CHARS)}…[truncated]` : firstLine;
}

export function installPrismaLogSink(logger: SinkLogger): void {
  const sink: PrismaLogSink = (level, event) => {
    const fields: Record<string, unknown> = {};
    const detail = prismaEventDetail(event?.message);
    if (detail) fields.detail = detail;
    if (typeof event?.target === 'string' && event.target.length > 0) fields.target = event.target;
    if (level === 'error') logger.error('Prisma client error', fields);
    else logger.warn('Prisma client warning', fields);
  };
  (globalThis as Record<symbol, unknown>)[PRISMA_LOG_SINK] = sink;
}
