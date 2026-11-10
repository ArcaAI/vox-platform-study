/**
 * TASK-1168 AC-10 — the platform view's "Turned platform defaults off" column. No gateway route
 * lists the tenants holding an `inference.platformDefaults.*` value, so the column says the count
 * is not available rather than showing a number it cannot know.
 */
import { cleanup, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderWithProviders } from '@/test/render';

import { TaskDefaultsScreen } from '../task-defaults-screen';
import { stubFetch } from './fixtures';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('TaskDefaultsScreen — platform view, tenants that turned platform defaults off (TASK-1168 AC-10)', () => {
  it('adds the column for each task and says the count is not available yet', async () => {
    stubFetch();
    renderWithProviders(<TaskDefaultsScreen />);
    const table = await screen.findByRole('table', { name: 'Platform task defaults' });
    expect(within(table).getByRole('columnheader', { name: 'Turned platform defaults off' })).toBeDefined();
    for (const label of ['Text generation', 'Speech-to-text', 'Text-to-speech']) {
      expect(within(within(table).getByRole('row', { name: new RegExp(label) })).getByText('Not available')).toBeDefined();
    }
  });
});
