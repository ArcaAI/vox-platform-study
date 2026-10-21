/**
 * TASK-1081 — the shared "Used by" block that sits in delete confirms and detail drawers.
 *
 * What is pinned: the four honest states (checking / could not check / unused / used), that
 * "could not check" says so in words and never reads as "unused", and that versions of one agent or
 * workflow fold into ONE row linking to where an admin can act on it.
 */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';
import { WhereUsedPanel, departmentUsageGroup, agentUsageGroup, workflowUsageGroup } from '..';

afterEach(cleanup);

describe('WhereUsedPanel', () => {
  it('shows a labelled skeleton while the lookup is running', () => {
    render(<WhereUsedPanel subject="this prompt" isPending count={undefined} groups={[]} />);

    expect(screen.getByLabelText(/checking where this prompt is used/i)).toBeTruthy();
  });

  it('says it could not check — never "unused" — when the lookup failed, and offers a retry', () => {
    const onRetry = vi.fn();
    render(
      <WhereUsedPanel
        subject="this prompt"
        isPending={false}
        error={new Error('boom')}
        onRetry={onRetry}
        errorHint="You can still delete it."
        count={undefined}
        groups={[]}
      />,
    );

    expect(screen.getByText(/couldn.t check where this prompt is used/i)).toBeTruthy();
    expect(screen.getByText('You can still delete it.')).toBeTruthy();
    expect(screen.queryByText(/not used/i)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(onRetry).toHaveBeenCalled();
  });

  it('says plainly when nothing uses it', () => {
    render(<WhereUsedPanel subject="this prompt" isPending={false} count={0} groups={[]} />);

    expect(screen.getByText(/nothing uses this prompt right now/i)).toBeTruthy();
  });

  it('lists the referrers by group, with counts and links', () => {
    render(
      <WhereUsedPanel
        subject="this prompt"
        isPending={false}
        count={3}
        groups={[
          agentUsageGroup([
            { slug: 'scribe', versionNumber: 2, status: 'PUBLISHED' },
            { slug: 'scribe', versionNumber: 1, status: 'DEPRECATED' },
          ]),
          workflowUsageGroup([{ id: 'wf-9', slug: 'soap', versionNumber: 3 }]),
          departmentUsageGroup([{ id: 'd-1', name: 'Cardiology', slots: ['revisit', 'dnaWritingStyle'] }]),
        ]}
      />,
    );

    expect(screen.getByText('Used by 3')).toBeTruthy();
    const agents = screen.getByRole('group', { name: 'Agents (1)' });
    const agentLink = within(agents).getByRole('link', { name: 'scribe' });
    expect(agentLink.getAttribute('href')).toBe('/agents?slug=scribe');
    expect(within(agents).getByText('v2 published, v1 deprecated')).toBeTruthy();

    const workflows = screen.getByRole('group', { name: 'Workflows (1)' });
    expect(within(workflows).getByRole('link', { name: 'soap' }).getAttribute('href')).toBe('/workflow-studio/wf-9');
    expect(within(workflows).getByText('v3')).toBeTruthy();

    const departments = screen.getByRole('group', { name: 'Departments (1)' });
    expect(within(departments).getByRole('link', { name: 'Cardiology' }).getAttribute('href')).toBe('/departments?dept=d-1');
    expect(within(departments).getByText('revisit prompt, DNA writing style')).toBeTruthy();
  });

  it('has no axe violations in any of its states', async () => {
    const groups = [
      agentUsageGroup([{ slug: 'scribe', versionNumber: 2, status: 'PUBLISHED' }]),
      departmentUsageGroup([{ id: 'd-1', name: 'Cardiology', slots: ['revisit'] }]),
    ];
    const states = [
      <WhereUsedPanel key="pending" subject="this prompt" isPending count={undefined} groups={[]} />,
      <WhereUsedPanel
        key="error"
        subject="this prompt"
        isPending={false}
        error={new Error('x')}
        onRetry={() => {}}
        errorHint="You can still delete it."
        count={undefined}
        groups={[]}
      />,
      <WhereUsedPanel key="empty" subject="this prompt" isPending={false} count={0} groups={[]} />,
      <WhereUsedPanel key="used" subject="this prompt" isPending={false} count={2} groups={groups} />,
    ];
    for (const state of states) {
      const { container, unmount } = render(state);
      expect(await axe(container)).toHaveNoViolations();
      unmount();
    }
  });

  it('omits groups with nothing in them', () => {
    render(
      <WhereUsedPanel
        subject="this template"
        isPending={false}
        count={1}
        groups={[agentUsageGroup([]), workflowUsageGroup([{ id: 'w', slug: 'a', versionNumber: 1 }])]}
      />,
    );

    expect(screen.queryByRole('group', { name: /agents/i })).toBeNull();
    expect(screen.getByRole('group', { name: 'Workflows (1)' })).toBeTruthy();
  });
});

describe('usage group builders', () => {
  it('fold the versions of one slug into a single row, newest version linked for workflows', () => {
    const group = workflowUsageGroup([
      { id: 'wf-new', slug: 'soap', versionNumber: 4 },
      { id: 'wf-old', slug: 'soap', versionNumber: 1 },
    ]);

    expect(group.items).toHaveLength(1);
    expect(group.items[0]).toMatchObject({ label: 'soap', detail: 'v4, v1', href: '/workflow-studio/wf-new' });
  });

  it('encode a slug that needs it', () => {
    expect(agentUsageGroup([{ slug: 'a b', versionNumber: 1, status: 'DRAFT' }]).items[0].href).toBe('/agents?slug=a%20b');
  });
});
