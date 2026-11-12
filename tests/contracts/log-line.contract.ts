/**
 * Reference checker for the HOPE log-line contract (TASK-1180).
 *
 * The fixture `log-line.fixture.json` is the source of truth; this checker and the
 * Python one in `packages/py-obs/tests` must give the same verdict on every fixture
 * case. Emitter tests (gateway logger, admin-console logger) import `checkLogLine`
 * and run it over lines they actually rendered.
 *
 * Returns the list of violations; an empty list means the line conforms.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

export interface LogLineFixture {
  maxLineBytes: number;
  levels: string[];
  severityNumber: Record<string, number>;
  requiredKeys: string[];
  forbiddenKeys: string[];
  otelMapping: Record<string, string>;
  cases: { name: string; valid: boolean; reason?: string; line: string }[];
}

export const LOG_LINE_FIXTURE = JSON.parse(
  readFileSync(path.resolve(__dirname, './log-line.fixture.json'), 'utf8'),
) as LogLineFixture;

const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/;
const TRACE_ID = /^[0-9a-f]{32}$/;
const SPAN_ID = /^[0-9a-f]{16}$/;

export function checkLogLine(line: string, fixture: LogLineFixture = LOG_LINE_FIXTURE): string[] {
  const violations: string[] = [];
  if (Buffer.byteLength(line, 'utf8') > fixture.maxLineBytes) violations.push('size');
  if (line.includes('\n')) {
    violations.push('newline');
    return violations;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return [...violations, 'not-json'];
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return [...violations, 'not-json'];
  }
  const rec = parsed as Record<string, unknown>;

  for (const key of fixture.requiredKeys) {
    if (!(key in rec)) violations.push(`missing:${key}`);
  }
  for (const key of fixture.forbiddenKeys) {
    if (key in rec) violations.push(`forbidden:${key}`);
  }
  if ('level' in rec && !fixture.levels.includes(rec.level as string)) {
    violations.push(`level:${String(rec.level)}`);
  }
  if ('timestamp' in rec && (typeof rec.timestamp !== 'string' || !ISO_UTC.test(rec.timestamp))) {
    violations.push('timestamp');
  }
  if ('message' in rec && (typeof rec.message !== 'string' || rec.message.length === 0)) {
    violations.push('message');
  }
  for (const key of ['service', 'version', 'env', 'logger'] as const) {
    if (key in rec && (typeof rec[key] !== 'string' || (rec[key] as string).length === 0)) {
      violations.push(key);
    }
  }
  if ('traceId' in rec && (typeof rec.traceId !== 'string' || !TRACE_ID.test(rec.traceId))) {
    violations.push('traceId');
  }
  if ('spanId' in rec && (typeof rec.spanId !== 'string' || !SPAN_ID.test(rec.spanId))) {
    violations.push('spanId');
  }
  if ('error' in rec) {
    const err = rec.error as Record<string, unknown> | null;
    if (err === null || typeof err !== 'object' || Array.isArray(err) || typeof err.type !== 'string') {
      violations.push('error');
    }
  }
  if ('truncated' in rec && rec.truncated !== true) violations.push('truncated');
  return violations;
}
