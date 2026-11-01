/**
 * TASK-1114 — the TASK-1091 pre-summary treatment, carried from the drawer's published bench into the
 * studio's Live text panel: the output space is reserved and `aria-busy` while the run streams, and when
 * the request's own records stated an allergy the result says it was checked against them
 * (client-derived; the gateway guard runs on the run path whatever the console shows).
 */
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { renderWithProviders } from '@/test/render';
import type { Agent } from '../../../api/types';
import type { LiveRunOutcome } from '../../task-panels';
import type { StudioRunBridge } from '../bridge';
import { LiveTextPanel } from '../live-text-panel';

function agent(overrides: Partial<Agent> = {}): Agent {
  return {
    id: 'a-1',
    tenantId: 'tnt-1',
    slug: 'case-notes-pre-summary',
    name: 'Case notes pre-summary',
    description: null,
    task: 'TEXT_GENERATION',
    versionNumber: 2,
    parentVersionId: null,
    sourceAgentId: null,
    sourceTenantId: null,
    sourceSlug: null,
    sourceVersionNumber: null,
    status: 'PUBLISHED',
    isActive: true,
    modelId: 'm-1',
    contextSchemaId: null,
    contextSchemaVersionNumber: null,
    modelSlug: 'lms-gemma',
    fallbacks: [],
    instruction: { systemPrompt: 'Summarise {{formatted_previous_visits}}' },
    parameters: {},
    inputSchema: null,
    outputSchema: null,
    tools: null,
    compiledConfig: { requiredVariables: ['formatted_previous_visits'] },
    compiledConfigChecksum: null,
    validationReport: null,
    validatedAt: null,
    publishedAt: '2026-09-02T10:00:00.000Z',
    deprecatedAt: null,
    resourceStatus: 'ENABLED',
    tags: [],
    createdAt: '2026-09-01T10:00:00.000Z',
    updatedAt: '2026-09-02T10:00:00.000Z',
    createdBy: null,
    updatedBy: null,
    version: 1,
    ...overrides,
  };
}

const RECORD_WITH_ALLERGY = '2025-11-14: Fever. Allergy: penicillin (rash).';
const MARKER = /allergies checked against prior records/i;

function harness(a: Agent) {
  let settle!: (outcome: LiveRunOutcome) => void;
  const startLiveRun = vi.fn(() => new Promise<LiveRunOutcome>((resolve) => (settle = resolve)));
  let run: (() => void) | null = null;
  const studio: StudioRunBridge = {
    registerRun: (next) => (run = next),
    registerStop: () => {},
    registerRerun: () => {},
    onRunningChange: () => {},
    onTrace: () => {},
  };
  const view = renderWithProviders(<LiveTextPanel agent={a} studio={studio} startLiveRun={startLiveRun} trace={null} />);
  return {
    ...view,
    startLiveRun,
    run: (records: string) => {
      fireEvent.change(screen.getByLabelText('formatted_previous_visits'), { target: { value: records } });
      act(() => run?.());
    },
    settle: (text: string) => act(async () => settle({ runId: 'r-1', status: 'COMPLETED', output: { text } })),
  };
}

afterEach(() => {
  vi.clearAllMocks();
  cleanup();
});

describe('LiveTextPanel — a pre-summary agent (TASK-1091 carried into the studio)', () => {
  it('reserves the output space while the run streams, then marks the allergy check', async () => {
    const view = harness(agent());
    view.run(RECORD_WITH_ALLERGY);

    const region = await screen.findByRole('region', { name: 'Output' });
    expect(region.getAttribute('aria-busy')).toBe('true');
    expect(region.className).toMatch(/min-h-/);
    expect(screen.queryByText(MARKER)).toBeNull();

    await view.settle('## Allergies\n- Allergy: penicillin (rash)');
    expect(screen.getByRole('region', { name: 'Output' }).getAttribute('aria-busy')).toBe('false');
    expect(screen.getByText(MARKER)).toBeTruthy();
    expect(await axe(view.container)).toHaveNoViolations();
  });

  it('no allergy in the request`s records: no marker', async () => {
    const view = harness(agent());
    view.run('2025-11-14: Fever. No known allergies.');
    await view.settle('## Active problems\n- Fever.');
    expect(screen.queryByText(MARKER)).toBeNull();
  });

  it('a department agent tagged with the pre-summary capability gets the same treatment', async () => {
    const view = harness(agent({ slug: 'dermatology-pre-summary', tags: ['capability:pre-summary'] }));
    view.run(RECORD_WITH_ALLERGY);
    await view.settle('Allergy: penicillin (rash)');
    expect(screen.getByText(MARKER)).toBeTruthy();
  });

  it('any other agent shows no marker', async () => {
    const view = harness(agent({ slug: 'clinic-summarizer' }));
    view.run(RECORD_WITH_ALLERGY);
    await view.settle('A summary.');
    expect(screen.queryByText(MARKER)).toBeNull();
  });
});
