import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkLogLine, LOG_LINE_FIXTURE } from '../../../../../tests/contracts/log-line.contract';
import { createLogger, setLogSink } from '../logger';

const lines: string[] = [];
afterEach(() => {
  setLogSink(null);
  lines.length = 0;
  vi.unstubAllEnvs();
});
function capture() {
  setLogSink((line) => lines.push(line));
}
function levelsEmitted(): string[] {
  capture();
  const log = createLogger('x');
  log.debug('d');
  log.info('i');
  log.warn('w');
  log.error('e');
  return lines.map((line) => JSON.parse(line).level as string);
}

describe('admin-console server logger (TASK-1180 FE-1)', () => {
  it('renders contract-conformant lines at every level', () => {
    vi.stubEnv('LOG_LEVEL', '');
    capture();
    const log = createLogger('hope-proxy');
    log.debug('Debug line');
    log.info('Info line', { requestId: 'req-1' });
    log.warn('Warn line', { status: 502, durationMs: 12 });
    log.error('Error line', { error: { type: 'TypeError', code: 'ECONNRESET' } });
    expect(lines).toHaveLength(3); // debug is off by default
    for (const line of lines) expect(checkLogLine(line)).toEqual([]);
    const parsed = JSON.parse(lines[0]!);
    expect(parsed).toMatchObject({ service: 'hope-admin-console', logger: 'hope-proxy', level: 'info', requestId: 'req-1' });
  });

  it('never emits forbidden or legacy keys, even when a caller passes them', () => {
    capture();
    createLogger('x').warn('Leaky', { body: 'a', transcript: 'b', text: 'c', authorization: 'd', request_id: 'e', ok: 1 });
    const line = lines[0]!;
    expect(checkLogLine(line)).toEqual([]);
    expect(JSON.parse(line)).toMatchObject({ ok: 1 });
    expect(line).not.toMatch(/"(body|transcript|text|authorization|request_id)"/);
  });

  it('keeps an oversized line under the contract size and marks it truncated', () => {
    capture();
    createLogger('x').error('Big', { blob: 'z'.repeat(50_000), error: { type: 'E' } });
    expect(Buffer.byteLength(lines[0]!)).toBeLessThanOrEqual(LOG_LINE_FIXTURE.maxLineBytes);
    expect(checkLogLine(lines[0]!)).toEqual([]);
    expect(JSON.parse(lines[0]!).truncated).toBe(true);
  });

  // Contract §5: LOG_LEVEL is the one level env name for every process.
  it('takes its level from the shared LOG_LEVEL', () => {
    vi.stubEnv('LOG_LEVEL', 'debug');
    expect(levelsEmitted()).toEqual(['debug', 'info', 'warn', 'error']);
    lines.length = 0;
    vi.stubEnv('LOG_LEVEL', 'WARN');
    expect(levelsEmitted()).toEqual(['warn', 'error']);
  });

  it('falls back to info for an absent or invalid LOG_LEVEL, and ignores any other level variable', () => {
    vi.stubEnv('LOG_LEVEL', 'verbose');
    vi.stubEnv('HOPE_LOG', 'debug');
    expect(levelsEmitted()).toEqual(['info', 'warn', 'error']);
  });
});
