/**
 * TASK-1109 R4 — plain-language playground error. The request route is a
 * debugging aid, not copy: it stays inside a collapsed "Request details"
 * disclosure until the caller asks for it.
 */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PlaygroundError } from '../playground-error';

afterEach(cleanup);

describe('PlaygroundError', () => {
  it('shows the title and description and wires Retry', () => {
    const onRetry = vi.fn();
    render(<PlaygroundError title="Couldn't load agents" description="Using the tenant default." onRetry={onRetry} retryLabel="Retry loading agents" />);

    expect(screen.getByRole('alert').textContent).toContain("Couldn't load agents");
    expect(screen.getByText('Using the tenant default.')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Retry loading agents' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('keeps the request route hidden until "Request details" is expanded', () => {
    render(<PlaygroundError title="Couldn't load agents" details={{ method: 'GET', path: '/agents?task=SPEECH_TO_TEXT', status: 404, requestId: 'req-1' }} />);

    const summary = screen.getByText('Request details');
    const disclosure = summary.closest('details') as HTMLDetailsElement;
    expect(disclosure.open).toBe(false);
    expect(screen.getByText('GET /agents?task=SPEECH_TO_TEXT').closest('details')).toBe(disclosure);

    fireEvent.click(summary);
    expect(disclosure.open).toBe(true);
    expect(screen.getByText('404')).toBeDefined();
    expect(screen.getByText('req-1')).toBeDefined();
  });

  it('renders no disclosure and no retry when neither is given', () => {
    render(<PlaygroundError title="Something went wrong" />);

    expect(screen.queryByText('Request details')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
