import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * TASK-1142 L3 — class-contract tests. jsdom computes no CSS, so these pin the
 * Tailwind classes that deliver the phone layout (AC-5 / AC-8 / AC-9).
 */
const read = (rel: string) => readFileSync(join(__dirname, '..', rel), 'utf8');

const STAT_STRIPS: Array<[string, number]> = [
  ['releases/components/releases-screen.tsx', 2],
  ['consumption-cost/components/consumption-cost-screen.tsx', 1],
  ['mlflow/components/mlflow-screen.tsx', 1],
  ['ai-operations-metrics/components/ai-operations-metrics-screen.tsx', 1],
  ['transcription-jobs/components/transcription-jobs-screen.tsx', 1],
  ['monitoring/components/monitoring-screen.tsx', 2],
  ['inference-engines/components/engine-screen.tsx', 1],
  ['ai-services/components/readiness-panel.tsx', 2],
];

describe('AC-5 stat strips are 2-up at base', () => {
  it.each(STAT_STRIPS)('%s', (file, count) => {
    const src = read(file);
    expect(src.match(/grid grid-cols-2 gap-(3|4) /g) ?? []).toHaveLength(count);
    expect(src).not.toMatch(/"grid gap-4 sm:grid-cols-2 xl:grid-cols-4"/);
  });

  it('queue detail six-tile strip is 2-up at base', () => {
    const src = read('queues/components/queue-detail-screen.tsx');
    expect(src).toContain('grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-6');
  });
});

describe('AC-8 consultation review container query', () => {
  it('both @3xl grids sit under an @container ancestor', () => {
    const src = read('consultation-review/components/consultation-review-screen.tsx');
    expect(src.match(/@3xl:grid-cols-2/g)).toHaveLength(2);
    expect(src.match(/className="@container[ "]/g)?.length).toBeGreaterThanOrEqual(2);
  });
});

describe('AC-9 login password padding', () => {
  it('reserves room for the 44px Show button on coarse pointers', () => {
    expect(read('auth/components/login-form.tsx')).toContain('className="pr-10 pointer-coarse:pr-14"');
  });
});
