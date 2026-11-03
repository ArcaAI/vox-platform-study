import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// TASK-1141 L4 (AC-8, AC-9). jsdom cannot evaluate CSS, so the contract is pinned on the class strings.
const read = (rel: string) => readFileSync(resolve(__dirname, '..', rel), 'utf8');

describe('AC-9 playground-llm text tab shows two panes on tablet', () => {
  const src = read('playground-llm/components/playground-llm-screen.tsx');
  it('goes two-pane from md, three-pane only from xl', () => {
    expect(src).toMatch(/md:grid-cols-\[minmax\(0,18rem\)_minmax\(0,1fr\)\] xl:grid-cols-\[/);
    expect(src).toContain('md:col-span-2 xl:col-span-1');
    expect(src).not.toContain('lg:grid-cols-[minmax(0,18rem)');
  });
});

describe('AC-8 card sets follow their container, not the viewport', () => {
  it.each([
    ['harness-ops/components/live-sessions-card.tsx', /grid-cols-2 [^"]*@sm:grid-cols-3/],
    ['playground-consultation/components/scribe/case-note-column.tsx', /grid-cols-2 [^"]*@sm:grid-cols-3/],
    ['dna-writing-styles/components/ingest-tab.tsx', /@2xl:grid-cols-2/],
    ['dna-writing-styles/components/schedule-tab.tsx', /@2xl:grid-cols-2/],
    ['playground-llm/components/guardrails-tab.tsx', /@2xl:grid-cols-2/],
    ['entitlements/components/tenant-override-panel.tsx', /@2xl:grid-cols-2/],
  ])('%s', (file, pattern) => {
    const src = read(file);
    expect(src).toMatch(pattern);
    expect(src).toContain('@container');
    expect(src).not.toMatch(/grid-cols-3 gap/);
  });
});
