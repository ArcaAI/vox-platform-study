'use client';

/**
 * TASK-1114 W2 — binds a panel's run/stop to the studio's header (Run, Ctrl/⌘+Enter, Stop) through
 * the frozen slot callbacks. The registered functions are stable wrappers over refs, so the studio
 * re-registers only when the panel's ability to run or stop changes, never on every keystroke.
 */
import { useEffect, useRef } from 'react';
import type { TaskTestPanelProps } from './types';

interface PanelWiring {
  canRun: boolean;
  running: boolean;
  run: () => void;
  stop: () => void;
}

export function usePanelWiring(
  { registerRun, registerStop, onRunningChange }: Pick<TaskTestPanelProps, 'registerRun' | 'registerStop' | 'onRunningChange'>,
  { canRun, running, run, stop }: PanelWiring,
): void {
  const runRef = useRef(run);
  const stopRef = useRef(stop);
  // Declared first, so it runs before the registration effects below on every commit.
  useEffect(() => {
    runRef.current = run;
    stopRef.current = stop;
  });

  useEffect(() => {
    registerRun(canRun && !running ? () => runRef.current() : null);
  }, [canRun, running, registerRun]);

  useEffect(() => {
    registerStop(running ? () => stopRef.current() : null);
  }, [running, registerStop]);

  useEffect(() => {
    onRunningChange(running);
  }, [running, onRunningChange]);

  // Unmount: the studio must not keep calling a panel that is gone.
  useEffect(
    () => () => {
      registerRun(null);
      registerStop(null);
    },
    [registerRun, registerStop],
  );
}
