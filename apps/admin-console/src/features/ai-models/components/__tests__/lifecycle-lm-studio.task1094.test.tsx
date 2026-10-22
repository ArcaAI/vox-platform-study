/**
 * TASK-1094 M13 — the registry never claims "Not downloaded" for a model whose serving host simply
 * did not answer, and explains why an LM Studio model is "not downloaded" (the bucket is not its store).
 */
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { LifecycleCell, lifecycleNote } from '../lifecycle-badge';
import { modelWith } from './fixtures.task1019';

afterEach(cleanup);

const silentService = { service: 'lm-studio', state: 'unknown' as const, device: null, bytes: null, inFlight: null, requestsPerMin: null, error: null };
const lmStudio = { servedBy: 'lm-studio', provider: 'lm-studio', format: 'GGUF' } as const;

describe('lifecycleNote', () => {
  it('names the silent host when the residency source did not answer', () => {
    const model = modelWith('m-1', 'Gemma', 'NOT_OBSERVED', lmStudio, { services: [silentService] });
    expect(lifecycleNote(model)).toBe('Unknown — LM Studio did not report');
  });

  it('explains that an LM Studio model "not downloaded" is a bucket check only', () => {
    const model = modelWith('m-1', 'Gemma', 'NOT_DOWNLOADED', lmStudio);
    expect(lifecycleNote(model)).toMatch(/LM Studio/);
    expect(lifecycleNote(model)).toMatch(/bucket/i);
  });

  it('says nothing extra for a model the bucket genuinely lacks on another engine', () => {
    expect(lifecycleNote(modelWith('m-2', 'Whisper', 'NOT_DOWNLOADED'))).toBeNull();
  });
});

describe('LifecycleCell', () => {
  it('shows the unknown-host note beside the badge', () => {
    const model = modelWith('m-1', 'Gemma', 'NOT_OBSERVED', lmStudio, { services: [silentService] });
    render(<LifecycleCell model={model} />);
    expect(screen.getByText('Not observed')).toBeTruthy();
    expect(screen.getByText('Unknown — LM Studio did not report')).toBeTruthy();
  });
});
