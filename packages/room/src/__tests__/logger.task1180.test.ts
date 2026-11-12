/**
 * TASK-1180 FE-5 — the room logger is injectable and silent by default.
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { errorName, getLogger, setLogger } from '../utils/logger.js';
import { ProcessorPipeline } from '../core/ProcessorPipeline.js';

describe('room logger', () => {
  afterEach(() => {
    setLogger(null);
    vi.restoreAllMocks();
  });

  it('defaults to a silent no-op', () => {
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    getLogger().warn('anything');
    getLogger().error('anything');
    expect(spy).not.toHaveBeenCalled();
  });

  it('routes to the installed logger and restores on null', () => {
    const warn = vi.fn();
    setLogger({ debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() });
    getLogger().warn('x', { a: 1 });
    expect(warn).toHaveBeenCalledWith('x', { a: 1 });
    setLogger(null);
    getLogger().warn('y');
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('errorName exposes the name, never the message', () => {
    expect(errorName(new TypeError('patient John has chest pain'))).toBe('TypeError');
    expect(errorName('str')).toBe('string');
  });

  it('a failing processor destroy logs the name only and never touches console', async () => {
    const warn = vi.fn();
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    setLogger({ debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() });
    const pipeline = new ProcessorPipeline();
    (pipeline as unknown as { processors: unknown[] }).processors = [
      { processor: { name: 'p1', destroy: () => Promise.reject(new Error('secret clinical text')) } },
    ];
    await (pipeline as unknown as { destroyAllProcessors(): Promise<void> }).destroyAllProcessors();
    expect(consoleWarn).not.toHaveBeenCalled();
    expect(JSON.stringify(warn.mock.calls)).not.toContain('secret clinical text');
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
