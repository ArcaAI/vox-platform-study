/**
 * TASK-1180 FE-4 — a bad frame is logged by type and length, never by content.
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setLogger } from '@arcaai/room';
import { MessageHandler } from '../websocket/MessageHandler';

describe('MessageHandler logging', () => {
  afterEach(() => {
    setLogger(null);
    vi.restoreAllMocks();
  });

  it('an unparseable frame logs its length, not its data, and never touches console', () => {
    const warn = vi.fn();
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    setLogger({ debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() });

    new MessageHandler().parseMessage('{"text":"patient reports chest pain" <<<');

    expect(consoleWarn).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).not.toContain('chest pain');
    expect(logged).toContain('"length":40');
  });

  it('an unknown message type logs the type only', () => {
    const warn = vi.fn();
    setLogger({ debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() });
    new MessageHandler().handleMessage({ type: 'mystery', text: 'secret' } as never);
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).toContain('mystery');
    expect(logged).not.toContain('secret');
  });
});
