/** TASK-1143 AC-21 — polite announcements that a busy tenant cannot turn into a flood. */
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useLiveAnnouncer } from '../use-live-announcer';

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('useLiveAnnouncer', () => {
  it('says the first change at once', () => {
    const { result } = renderHook(() => useLiveAnnouncer());
    act(() => result.current.announce('Recording paused'));
    expect(result.current.message.trim()).toBe('Recording paused');
  });

  it('holds a burst back and says it once, as a count with the latest', () => {
    const { result } = renderHook(() => useLiveAnnouncer(10_000));
    act(() => result.current.announce('First'));
    act(() => result.current.announce('Second'));
    act(() => result.current.announce('Third'));
    expect(result.current.message.trim()).toBe('First');

    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(result.current.message.trim()).toBe('2 more updates. Latest: Third');
  });

  it('says a single held change as it is, and speaks again once the window has passed', () => {
    const { result } = renderHook(() => useLiveAnnouncer(10_000));
    act(() => result.current.announce('First'));
    act(() => result.current.announce('Second'));
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(result.current.message.trim()).toBe('Second');

    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    act(() => result.current.announce('Third'));
    expect(result.current.message.trim()).toBe('Third');
  });

  it('makes a repeated message differ, so a screen reader reads it again', () => {
    const { result } = renderHook(() => useLiveAnnouncer(1_000));
    act(() => result.current.announce('Same'));
    const first = result.current.message;
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    act(() => result.current.announce('Same'));
    expect(result.current.message).not.toBe(first);
    expect(result.current.message.trim()).toBe('Same');
  });

  it('cancels what it was holding on unmount', () => {
    const { result, unmount } = renderHook(() => useLiveAnnouncer(10_000));
    act(() => result.current.announce('First'));
    act(() => result.current.announce('Second'));
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
