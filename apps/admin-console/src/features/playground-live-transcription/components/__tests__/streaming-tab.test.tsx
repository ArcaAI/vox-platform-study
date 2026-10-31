/**
 * A11y contract for the degraded-connection banner. The banner
 * is the clinician-facing signal that outbound audio was silently dropped, so it
 * must: announce via a polite status live region, carry meaning in icon + text
 * (never color alone), and keep the churning per-connection frame count OUT of
 * the announcement (aria-hidden), shown only while the current connection drops.
 */
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { DegradedBanner, SessionPanel, TranscriptPane } from '../streaming-tab';
import type { LiveTranscriptRow, UseLiveSttSessionResult } from '../../api';

afterEach(cleanup);

/** Minimal `live` view for TranscriptPane — it only reads status/finals/partial/meta. */
function makeLive(finals: LiveTranscriptRow[]): UseLiveSttSessionResult {
  return {
    status: 'streaming',
    finals,
    partial: null,
    lastSeq: finals.at(-1)?.seq ?? null,
    lastLatencyMs: finals.at(-1)?.latencyMs ?? null,
  } as unknown as UseLiveSttSessionResult;
}

function finalRow(id: number, text: string, speakerLabel?: string): LiveTranscriptRow {
  return { id, text, isFinal: true, receivedAt: Date.UTC(2026, 6, 11, 12, id), latencyMs: 100, seq: id, speakerLabel };
}

describe('TranscriptPane speaker rendering', () => {
  it('renders the per-segment speaker label as a prefix before the text', () => {
    render(<TranscriptPane live={makeLive([finalRow(1, 'patient reports headache', 'Speaker 1')])} />);

    // The clinician sees "Speaker 1:" attribution ahead of the utterance.
    expect(screen.getByText('Speaker 1')).toBeTruthy();
    expect(screen.getByText('patient reports headache')).toBeTruthy();
  });

  it('renders no speaker prefix when the segment carries no label (attribution absent)', () => {
    render(<TranscriptPane live={makeLive([finalRow(2, 'no attribution here')])} />);

    expect(screen.getByText('no attribution here')).toBeTruthy();
    expect(screen.queryByText(/Speaker/)).toBeNull();
  });
});

describe('TranscriptPane ASR degradation banner (TASK-1048)', () => {
  it('shows a persistent status banner above the transcript listing what is off, and none otherwise', () => {
    const { rerender } = render(<TranscriptPane live={makeLive([finalRow(1, 'hello')])} />);
    expect(screen.queryByTestId('asr-degradation-banner')).toBeNull();

    const live = { ...makeLive([finalRow(1, 'hello')]), degradations: [{ key: 'DIARIZATION_MODEL_MISSING', label: 'Speaker labels are off — no speaker model is configured' }] } as UseLiveSttSessionResult;
    rerender(<TranscriptPane live={live} />);
    const banner = screen.getByTestId('asr-degradation-banner');
    expect(banner.getAttribute('role')).toBe('status');
    expect(banner.textContent).toMatch(/Speaker labels are off/);
    // Above the transcript log in document order.
    const log = screen.getByRole('log');
    expect(banner.compareDocumentPosition(log) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe('DegradedBanner (C6-01)', () => {
  it('announces the permanent loss via a polite status region, in text and an icon (not color alone)', () => {
    render(<DegradedBanner droppedFrameCount={3} />);

    const status = screen.getByRole('status');
    expect(status.getAttribute('aria-live')).toBe('polite');
    // Past/stative copy — the transcript stays incomplete even after recovery.
    expect(status.textContent).toMatch(/audio was dropped/i);
    expect(status.textContent).toMatch(/transcript is incomplete/i);
    // Meaning is reinforced by an icon, so it never rides on color alone.
    expect(status.querySelector('svg')).not.toBeNull();
  });

  it('keeps the churning per-connection frame count out of the announcement (aria-hidden sub-line)', () => {
    render(<DegradedBanner droppedFrameCount={3} />);

    const countLine = screen.getByText(/3 audio frames dropped on the current connection/i);
    expect(countLine.getAttribute('aria-hidden')).toBe('true');
  });

  it('omits the count sub-line when the current connection has dropped nothing', () => {
    render(<DegradedBanner droppedFrameCount={0} />);

    // The sticky banner still shows (driven by the latch, not the count)...
    expect(screen.getByRole('status')).toBeTruthy();
    // ...but there is no "0 frames dropped" noise.
    expect(screen.queryByText(/dropped on the current connection/i)).toBeNull();
  });
});

describe('SessionPanel (board 50.2)', () => {
  it('derives segment and distinct speaker counts from finals and shows the session id', () => {
    const live = {
      ...makeLive([finalRow(1, 'a', 'Speaker 1'), finalRow(2, 'b', 'Speaker 2'), finalRow(3, 'c', 'Speaker 1'), finalRow(4, 'd')]),
      session: { sessionId: 'sess-9', currentActive: 1, maxConcurrent: 3 },
      droppedFrameCount: 0,
    } as unknown as UseLiveSttSessionResult;
    render(<SessionPanel live={live} now={0} />);
    expect(screen.getByText('Segments').nextSibling?.textContent).toBe('4');
    expect(screen.getByText('Speakers').nextSibling?.textContent).toBe('2');
    expect(screen.getByText('sess-9')).toBeTruthy();
    expect(screen.getByText('Sessions 1/3')).toBeTruthy();
    expect(screen.queryByText(/Agent chosen by/)).toBeNull();
  });
});
