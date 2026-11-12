import { describe, expect, it } from 'vitest';

import { checkLogLine, LOG_LINE_FIXTURE } from './log-line.contract';

describe('log-line contract (TASK-1180 fixture parity)', () => {
  it('is not vacuous', () => {
    expect(LOG_LINE_FIXTURE.cases.filter((c) => c.valid).length).toBeGreaterThanOrEqual(3);
    expect(LOG_LINE_FIXTURE.cases.filter((c) => !c.valid).length).toBeGreaterThanOrEqual(10);
  });

  it('maps every level to the OTel severity number', () => {
    expect(Object.keys(LOG_LINE_FIXTURE.severityNumber).sort()).toEqual([...LOG_LINE_FIXTURE.levels].sort());
  });

  it('maps every required key onto an OTel field', () => {
    for (const key of LOG_LINE_FIXTURE.requiredKeys) {
      expect(LOG_LINE_FIXTURE.otelMapping[key], key).toBeDefined();
    }
  });

  it.each(LOG_LINE_FIXTURE.cases.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    const violations = checkLogLine(c.line);
    if (c.valid) {
      expect(violations).toEqual([]);
    } else {
      expect(violations).toContain(c.reason);
    }
  });

  it('rejects a line over the size cap', () => {
    const big = JSON.stringify({
      timestamp: '2026-11-12T10:43:56.502Z',
      level: 'info',
      message: 'x',
      service: 'hope-api',
      version: '1',
      env: 'dev',
      logger: 'L',
      blob: 'a'.repeat(LOG_LINE_FIXTURE.maxLineBytes),
    });
    expect(checkLogLine(big)).toContain('size');
  });
});
