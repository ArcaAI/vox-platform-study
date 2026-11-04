/** The sweep: one N at a time, under a hard wall-clock limit, with a bounded teardown. */
import { setMaxListeners } from 'node:events';
import { summarizeStep, type StepReport } from './report';
import { createSessionState, runSession, settleOn, type SessionApi, type SessionPlan } from './session';
import { planSessionFrames } from './wav';

export interface SweepConfig {
  steps: readonly number[];
  durationSec: number;
  frameMs: number;
  staggerMs: number;
  cooldownMs: number;
  maxWallMs: number;
  connectTimeoutMs: number;
  readyTimeoutMs: number;
  finalizeTimeoutMs: number;
  closeTimeoutMs: number;
  /** After a stop, how long sessions get to end before the run reports the ones that have not. */
  teardownBudgetMs: number;
  /** Frames per audio file. */
  libraries: readonly (readonly Uint8Array[])[];
}

export interface SweepResult {
  steps: StepReport[];
  /** Why the sweep stopped early: the abort reason. `null` when it ran to the end. */
  stoppedBy: string | null;
}

async function runStep(n: number, config: SweepConfig, api: SessionApi, signal: AbortSignal): Promise<StepReport> {
  const plans: SessionPlan[] = Array.from({ length: n }, (_, index) => ({
    index,
    frames: planSessionFrames(config.libraries, index, config.durationSec, config.frameMs),
    frameMs: config.frameMs,
    connectTimeoutMs: config.connectTimeoutMs,
    readyTimeoutMs: config.readyTimeoutMs,
    finalizeTimeoutMs: config.finalizeTimeoutMs,
    closeTimeoutMs: config.closeTimeoutMs,
  }));
  const states = plans.map(createSessionState);

  const running = Promise.all(
    plans.map(async (plan, index) => {
      const state = states[index];
      if (!state) return;
      if (plan.index > 0) await settleOn([], plan.index * config.staggerMs, signal);
      await runSession(state, plan, api, signal);
    }),
  );

  // The budget starts when the run is stopped, so it bounds teardown and never a healthy step.
  let budgetTimer: ReturnType<typeof setTimeout> | undefined;
  let armBudget: () => void = () => undefined;
  const budget = new Promise<void>((resolve) => {
    armBudget = () => {
      budgetTimer = setTimeout(resolve, config.teardownBudgetMs);
    };
    if (signal.aborted) armBudget();
    else signal.addEventListener('abort', armBudget, { once: true });
  });
  await Promise.race([running, budget]);
  clearTimeout(budgetTimer);
  signal.removeEventListener('abort', armBudget);

  for (const { record } of states) {
    if (record.outcome === 'running') {
      record.outcome = 'aborted';
      record.reason = String(signal.reason);
    }
    if (record.teardown === 'pending') record.teardown = 'incomplete';
  }
  return summarizeStep(n, config.frameMs, states);
}

export async function runSweep(
  config: SweepConfig,
  api: SessionApi,
  controller: AbortController,
  onStep: (steps: readonly StepReport[]) => Promise<void>,
): Promise<SweepResult> {
  const { signal } = controller;
  // One waiter per session per timer: far beyond the default warning threshold, and all of them are removed.
  setMaxListeners(0, signal);
  const hardLimit = setTimeout(() => controller.abort('hard-limit'), config.maxWallMs);
  const steps: StepReport[] = [];
  try {
    for (const [position, n] of config.steps.entries()) {
      if (signal.aborted) break;
      steps.push(await runStep(n, config, api, signal));
      await onStep(steps);
      if (position < config.steps.length - 1) await settleOn([], config.cooldownMs, signal);
    }
  } finally {
    clearTimeout(hardLimit);
  }
  return { steps, stoppedBy: signal.aborted ? String(signal.reason) : null };
}
