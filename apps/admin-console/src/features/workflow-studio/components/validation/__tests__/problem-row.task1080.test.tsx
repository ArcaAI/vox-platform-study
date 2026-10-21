/**
 * TASK-1080 F-13 — a problem row says how to fix it (by finding code), not only what is wrong.
 */
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProblemRow } from '../problem-row';
import { howToFix } from '../../../lib/finding-fixes';
import type { WorkflowFinding } from '../../../api/types';

afterEach(() => cleanup());

const finding = (overrides: Partial<WorkflowFinding> = {}): WorkflowFinding => ({
  ruleId: 'WF-C-004',
  ruleClass: 'schema',
  severity: 'ERROR',
  nodeId: 'n1',
  message: 'the referenced agent does not exist',
  ...overrides,
});

describe('ProblemRow — how to fix (F-13)', () => {
  it('adds the fix for a known code', () => {
    render(
      <ul>
        <ProblemRow finding={finding({ code: 'AGENT_REF_MISSING' })} onActivate={vi.fn()} />
      </ul>,
    );
    expect(screen.getByText(/how to fix/i).textContent).toMatch(/pick a published agent/i);
  });

  it('adds nothing for a finding without a known code', () => {
    render(
      <ul>
        <ProblemRow finding={finding()} onActivate={vi.fn()} />
      </ul>,
    );
    expect(screen.queryByText(/how to fix/i)).toBeNull();
  });

  it('covers every publish-gate code the contract declares', async () => {
    const { WORKFLOW_PUBLISH_FINDING_CODES } = await import('@arcaai/workflow-contract');
    for (const code of WORKFLOW_PUBLISH_FINDING_CODES) expect(howToFix(code), code).toBeTruthy();
  });
});
