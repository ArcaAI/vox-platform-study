/**
 * TASK-1114 AC-13 (text) — TEXT_GENERATION renders no task panel (the studio owns that run), and the
 * structured-output view validates a settled output against the authored schema, shows the
 * problems, and while streaming shows the partial text without parsing it.
 */
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { axe } from 'vitest-axe';
import { StructuredOutputView } from '../task-test-panel';
import { agentRow, renderPanel } from './panel-harness';

afterEach(() => {
  cleanup();
  document.documentElement.classList.remove('dark');
});

const SCHEMA = {
  type: 'object',
  required: ['summary', 'severity'],
  properties: { summary: { type: 'string' }, severity: { type: 'string', enum: ['low', 'high'] } },
};

describe('TaskTestPanel — text generation', () => {
  it('renders nothing and registers no run (the studio owns the text run)', () => {
    const view = renderPanel(agentRow({ task: 'TEXT_GENERATION' }));
    expect(view.container.textContent).toBe('');
    expect(view.props.registerRun).not.toHaveBeenCalledWith(expect.any(Function));
  });
});

describe('StructuredOutputView', () => {
  it('says the output matches the schema and shows it as JSON', () => {
    render(<StructuredOutputView output={JSON.stringify({ summary: 'Stable.', severity: 'low' })} outputSchema={SCHEMA} />);
    expect(screen.getByText('Matches the output schema')).toBeTruthy();
    expect(screen.getByText(/"Stable\."/)).toBeTruthy();
  });

  it('lists every schema problem of an invalid output', () => {
    render(<StructuredOutputView output={{ summary: 1 }} outputSchema={SCHEMA} />);
    expect(screen.getByText(/Does not match the output schema/)).toBeTruthy();
    const problems = screen.getByRole('list', { name: 'Schema problems' });
    expect(problems.textContent).toMatch(/severity/);
    expect(problems.textContent).toMatch(/summary/);
  });

  it('reports output that is not JSON when a schema is authored', () => {
    render(<StructuredOutputView output="Not JSON at all" outputSchema={SCHEMA} />);
    expect(screen.getByText(/not valid JSON/)).toBeTruthy();
    expect(screen.getByText('Not JSON at all')).toBeTruthy();
  });

  it('shows plain text as text when no schema is authored', () => {
    render(<StructuredOutputView output="Plain answer." />);
    expect(screen.getByText('Plain answer.')).toBeTruthy();
    expect(screen.queryByText(/schema/i)).toBeNull();
  });

  it('shows partial text while streaming and never parses it', () => {
    render(<StructuredOutputView output={'{"summary": "Sta'} outputSchema={SCHEMA} streaming />);
    expect(screen.getByText('{"summary": "Sta')).toBeTruthy();
    expect(screen.queryByText(/not valid JSON/)).toBeNull();
    expect(screen.queryByText(/Does not match/)).toBeNull();
    expect(screen.getByText(/validated when the output settles/)).toBeTruthy();
  });

  it('has no axe violations in either theme', async () => {
    const { container } = render(
      <div>
        <StructuredOutputView output={{ summary: 1 }} outputSchema={SCHEMA} />
        <StructuredOutputView output={JSON.stringify({ summary: 'Stable.', severity: 'low' })} outputSchema={SCHEMA} />
      </div>,
    );
    expect(await axe(container)).toHaveNoViolations();
    document.documentElement.classList.add('dark');
    expect(await axe(container)).toHaveNoViolations();
  });
});
