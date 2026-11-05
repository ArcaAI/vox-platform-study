/** TASK-1157 — a workflow-only agent has real users, so the dialog must not say nothing depends on it. */
import { cleanup, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { ActivateVersionDialog } from '../lifecycle-dialogs';

afterEach(cleanup);

describe('TASK-1157 activating a version of a workflow-only agent', () => {
  it('says published workflows keep their pinned version, not that nothing uses the slug', () => {
    renderWithProviders(
      <ActivateVersionDialog open onOpenChange={() => {}} itemLabel="Agent" slug="agent" versionNumber={2} assignment={{ workflowCount: 2 }} onConfirm={() => {}} />,
    );
    expect(screen.getByText(/2 published workflows run this agent on the version they pin/i)).toBeDefined();
    expect(screen.queryByText(/Nothing is assigned to this slug/i)).toBeNull();
  });
});
