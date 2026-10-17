/**
 * TASK-1071 — the pure telemetry helpers: version, UUIDv7, route templates, operation names.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { SDK_NAME, SDK_VERSION, logicalOperationName, templatePathsInText, toRouteTemplate, uuidv7 } from '../telemetry';

describe('SDK identity', () => {
  it('names the tracer after the package and pins the version to package.json', () => {
    const manifest = JSON.parse(readFileSync(join(__dirname, '../../../package.json'), 'utf8')) as { name: string; version: string };
    expect(SDK_NAME).toBe(manifest.name);
    expect(SDK_VERSION).toBe(manifest.version);
  });
});

describe('uuidv7', () => {
  it('is RFC 9562 v7 and carries the current millisecond timestamp', () => {
    const before = Date.now();
    const id = uuidv7();
    const after = Date.now();
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    const ms = parseInt(id.replace(/-/g, '').slice(0, 12), 16);
    expect(ms).toBeGreaterThanOrEqual(before);
    expect(ms).toBeLessThanOrEqual(after);
  });

  it('does not repeat', () => {
    const ids = new Set(Array.from({ length: 500 }, () => uuidv7()));
    expect(ids.size).toBe(500);
  });
});

describe('toRouteTemplate', () => {
  it.each([
    ['/consultations/0190f3a1-7b2c-7d4e-8f00-123456789abc/summary', '/consultations/:id/summary'],
    ['/consultations/42/attachments/7/complete', '/consultations/:id/attachments/:id/complete'],
    ['/agents?task=SPEECH_TO_TEXT', '/agents'],
    ['/users/jane.doe%40example.com', '/users/:id'],
    ['/jobs/5f2b9c1e8a7d', '/jobs/:id'],
    ['/workflows/soap-note/runs', '/workflows/soap-note/runs'],
    ['/runs/AbCdEf0123456789XyZ', '/runs/:id'],
    ['/auth/me#frag', '/auth/me'],
  ])('%s → %s', (input, expected) => {
    expect(toRouteTemplate(input)).toBe(expected);
  });

  it('templates path tokens inside free text', () => {
    expect(templatePathsInText('HTTP GET /consultations/0190f3a1-7b2c-7d4e-8f00-123456789abc/summary?x=1 500')).toBe(
      'HTTP GET /consultations/:id/summary 500',
    );
  });
});

describe('logicalOperationName', () => {
  it.each([
    ['POST', '/consultations/open', 'hope.consultations.open'],
    ['POST', '/consultations/:id/summary/async', 'hope.consultations.summary.async'],
    ['GET', '/consultations', 'hope.consultations.list'],
    ['GET', '/consultations/:id', 'hope.consultations.get'],
    ['POST', '/workflows/:id/runs', 'hope.workflows.runs'],
    ['POST', '/auth/stream-ticket', 'hope.auth.stream_ticket'],
  ])('%s %s → %s', (method, template, expected) => {
    expect(logicalOperationName(method, template)).toBe(expected);
  });
});
