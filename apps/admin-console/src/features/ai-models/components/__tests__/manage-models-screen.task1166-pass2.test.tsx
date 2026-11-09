/**
 * TASK-1166 browser pass 2, lane B (N-6): singular count, full "Available to" value, and an honest
 * lifecycle / availability for a model served by a registered provider (HOPE downloads nothing for it).
 */
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { AvailabilityBadge } from '../availability-badge';
import { LifecycleCell } from '../lifecycle-badge';
import { ManageModelsScreen } from '../manage-models-screen';
import { modelWith } from './fixtures.task1019';

beforeAll(() => {
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const providerServed = { libraryName: 'openai-compatible', deploymentKind: 'SELF_HOSTED', availability: 'MISSING' } as const;

function stubList(models: unknown[]) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ data: models, total: models.length, page: 0, limit: 25, totalPages: models.length ? 1 : 0 })),
  );
}

describe('registry header count', () => {
  it('says "1 model", not "1 models"', async () => {
    stubList([modelWith('m-1', 'Only model', 'DOWNLOADED')]);
    renderWithProviders(<ManageModelsScreen />);
    expect(await screen.findByText('1 model in the platform catalogue')).toBeTruthy();
  });

  it('keeps the plural for other counts', async () => {
    stubList([modelWith('m-1', 'A', 'DOWNLOADED'), modelWith('m-2', 'B', 'DOWNLOADED')]);
    renderWithProviders(<ManageModelsScreen />);
    expect(await screen.findByText('2 models in the platform catalogue')).toBeTruthy();
  });
});

describe('Available to column', () => {
  it('carries the full value as a title and wraps instead of clipping', async () => {
    stubList([modelWith('m-1', 'Plans model', 'DOWNLOADED', { limitedToPlans: ['PRO', 'ENTERPRISE'] } as never)]);
    renderWithProviders(<ManageModelsScreen />);
    await screen.findByText('Plans model');
    const cell = document.querySelector('[data-available-to]');
    expect(cell).toBeTruthy();
    expect(cell?.getAttribute('title')).toBe(cell?.textContent);
    expect(cell?.className).toContain('whitespace-normal');
  });
});

describe('a model served by a registered provider', () => {
  it('reads "Not observed" in the lifecycle cell, not "Not downloaded"', () => {
    const model = modelWith('m-9', 'LM Studio Qwen', 'NOT_DOWNLOADED', providerServed);
    render(<LifecycleCell model={model} />);
    expect(screen.getByText('Not observed')).toBeTruthy();
    expect(screen.queryByText('Not downloaded')).toBeNull();
  });

  it('still shows a real failure for a provider-served model', () => {
    const model = modelWith('m-9', 'LM Studio Qwen', 'DOWNLOAD_FAILED', providerServed);
    render(<LifecycleCell model={model} />);
    expect(screen.getByText('Download failed')).toBeTruthy();
  });

  it('keeps "Not downloaded" for a bucket-served model', () => {
    render(<LifecycleCell model={modelWith('m-2', 'Whisper', 'NOT_DOWNLOADED')} />);
    expect(screen.getByText('Not downloaded')).toBeTruthy();
  });

  it('reads "Not applicable" in the availability badge, not "Missing"', () => {
    render(<AvailabilityBadge availability="MISSING" servedByProvider />);
    expect(screen.getByText('Not applicable')).toBeTruthy();
    expect(screen.queryByText('Missing')).toBeNull();
  });

  it('keeps "Missing" for a bucket-served model', () => {
    render(<AvailabilityBadge availability="MISSING" />);
    expect(screen.getByText('Missing')).toBeTruthy();
  });
});
