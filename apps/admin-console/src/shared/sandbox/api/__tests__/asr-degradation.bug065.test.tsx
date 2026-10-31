/**
 * BUG-065 — a `script_mismatch` frame is a one-time INFORMATIONAL notice, not a degradation.
 *
 * Nothing is switched off when the worker reports `script_mismatch` (the TASK-946 tripwire
 * reports, it does not censor; TASK-1092 publishes the words unchanged), so it must not say
 * "Some optional processing is off". Every genuine degradation keeps the old banner and toast.
 */
import { act, render, renderHook, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

const toastWarning = vi.hoisted(() => vi.fn());
const toastInfo = vi.hoisted(() => vi.fn());
vi.mock('sonner', () => ({ toast: { warning: toastWarning, info: toastInfo, error: vi.fn(), success: vi.fn() } }));

import { describeStatusFrame, SCRIPT_MISMATCH_NOTICE, useAsrDegradations } from '../asr-degradation';
import { AsrDegradationBanner } from '../../components/asr-degradation-banner';

const DEGRADATION_TITLE = 'Some optional processing is off for this session';

beforeEach(() => {
  toastWarning.mockClear();
  toastInfo.mockClear();
});

describe('describeStatusFrame — script_mismatch (BUG-065)', () => {
  it('describes script_mismatch as a notice in the known-limitation wording', () => {
    expect(describeStatusFrame({ status: 'degraded', reason: 'script_mismatch' })).toEqual({
      key: 'script_mismatch',
      label: SCRIPT_MISMATCH_NOTICE,
      kind: 'notice',
    });
    expect(SCRIPT_MISMATCH_NOTICE).toBe('This model may write some words in Malayalam script');
  });

  it.each(['vad_unavailable', 'diarization_unavailable', 'lexicon_unavailable', 'brand_new_reason'])(
    '%s stays a degradation',
    (reason) => {
      expect(describeStatusFrame({ status: 'degraded', reason })?.kind).not.toBe('notice');
    },
  );
});

describe('useAsrDegradations — notices (BUG-065)', () => {
  it('a script_mismatch alone raises ONE info toast and never the degradation warning', () => {
    const { result } = renderHook(() => useAsrDegradations());
    act(() => result.current.addStatusFrame({ status: 'degraded', reason: 'script_mismatch' }));
    act(() => result.current.addStatusFrame({ status: 'degraded', reason: 'script_mismatch' }));
    expect(toastInfo).toHaveBeenCalledTimes(1);
    expect(toastInfo).toHaveBeenCalledWith(SCRIPT_MISMATCH_NOTICE);
    expect(toastWarning).not.toHaveBeenCalled();
  });

  it('a genuine degradation after the notice still raises the degradation warning, once', () => {
    const { result } = renderHook(() => useAsrDegradations());
    act(() => result.current.addStatusFrame({ status: 'degraded', reason: 'script_mismatch' }));
    act(() => result.current.addStatusFrame({ status: 'degraded', reason: 'vad_unavailable' }));
    act(() => result.current.addWarnings([{ code: 'DIARIZATION_MODEL_MISSING' }]));
    expect(toastWarning).toHaveBeenCalledTimes(1);
    expect(toastWarning).toHaveBeenCalledWith(DEGRADATION_TITLE, { description: 'Transcription is still running.' });
    expect(result.current.items.map((i) => i.key)).toEqual(['script_mismatch', 'vad_unavailable', 'DIARIZATION_MODEL_MISSING']);
  });
});

describe('AsrDegradationBanner — notices (BUG-065)', () => {
  it('a notice alone renders an informational notice, not the "processing is off" banner', () => {
    render(<AsrDegradationBanner items={[{ key: 'script_mismatch', label: SCRIPT_MISMATCH_NOTICE, kind: 'notice' }]} />);
    expect(screen.queryByTestId('asr-degradation-banner')).toBeNull();
    expect(screen.queryByText(DEGRADATION_TITLE)).toBeNull();
    expect(screen.getByTestId('asr-notice').textContent).toContain(SCRIPT_MISMATCH_NOTICE);
    expect(screen.getByRole('status')).toBeTruthy();
  });

  it('genuine degradations keep the banner unchanged and the notice sits apart from it', async () => {
    const { container } = render(
      <AsrDegradationBanner
        items={[
          { key: 'script_mismatch', label: SCRIPT_MISMATCH_NOTICE, kind: 'notice' },
          { key: 'vad_unavailable', label: 'Voice activity detection is off — speech is split by loudness instead' },
        ]}
      />,
    );
    const banner = screen.getByTestId('asr-degradation-banner');
    expect(banner.textContent).toContain(DEGRADATION_TITLE);
    expect(banner.textContent).toContain('Transcription is still running.');
    expect(banner.textContent).toContain('Voice activity detection is off');
    expect(banner.textContent).not.toContain(SCRIPT_MISMATCH_NOTICE);
    expect(screen.getByTestId('asr-notice').textContent).toContain(SCRIPT_MISMATCH_NOTICE);
    expect(await axe(container)).toHaveNoViolations();
  });
});
