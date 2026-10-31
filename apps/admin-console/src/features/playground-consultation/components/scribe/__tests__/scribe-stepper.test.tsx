/** TASK-1109 board 50.1 — the stepper says where the visit is in text, not colour alone. */
import { cleanup, render, screen } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { afterEach, describe, expect, it } from 'vitest';
import { ScribeStepper } from '../scribe-stepper';

afterEach(cleanup);

describe('ScribeStepper', () => {
  it('renders nothing without a consultation', () => {
    const { container } = render(<ScribeStepper status={null} hasNote={false} />);
    expect(container.firstChild).toBeNull();
  });

  it('marks the current step with aria-current and a text state', async () => {
    const { container } = render(<ScribeStepper status="STOPPED" hasNote />);
    const list = screen.getByRole('list', { name: /consultation progress/i });
    const current = list.querySelector('[aria-current="step"]') as HTMLElement;
    expect(current.textContent).toMatch(/Review note/);
    expect(screen.getAllByText(/done/i)).toHaveLength(2);
    expect(await axe(container)).toHaveNoViolations();
  });
});
