/**
 * TASK-1080 C1 #5 / #8 — one reading of a failed test run, shared by the draft bench and the
 * published-agent test.
 *
 * A toast disappears; a refused test run is exactly when the author needs to read what was wrong
 * and try again. So every failure becomes a {@link TestFailure} the panel renders persistently,
 * with a Retry. Copy is plain language — no HTTP status, no endpoint — and the gateway's own
 * structured detail (`problems`, `missingVariables`, `findings`) is listed rather than flattened.
 */
import { GatewayError } from '@/shared/api';
import { classifyGuardrailError, type GuardrailErrorOutcome } from '@/shared/guardrail';
import type { AgentFinding } from '../api/types';
import { contextWindowCopy } from './test-error-copy';

export type TestFailure =
  | { kind: 'guardrail'; outcome: GuardrailErrorOutcome; title: string; detail: string }
  | { kind: 'findings'; findings: AgentFinding[]; title: string; detail: string }
  | { kind: 'problems'; items: string[]; title: string; detail: string }
  | { kind: 'limit'; title: string; detail: string }
  | { kind: 'message'; title: string; detail: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0) : [];
}

function findingsOf(value: unknown): AgentFinding[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is AgentFinding => isRecord(entry) && typeof entry.message === 'string' && typeof entry.code === 'string');
}

export function describeTestFailure(error: unknown): TestFailure {
  const guardrail = classifyGuardrailError(error);
  if (guardrail) return { kind: 'guardrail', outcome: guardrail, title: 'A safety check stopped this run', detail: '' };

  if (!(error instanceof GatewayError)) {
    return { kind: 'message', title: 'The test run failed', detail: 'The request did not complete. Check your connection and try again.' };
  }

  const body = isRecord(error.details) ? error.details : {};
  const windowCopy = contextWindowCopy(error.message, typeof body.code === 'string' ? body.code : null);
  if (windowCopy) return { kind: 'message', title: 'The input is too long for this model', detail: windowCopy };

  if (error.status === 402) {
    return { kind: 'limit', title: 'The monthly spend limit is reached', detail: "Nothing was run or billed. Raise the tenant's spend limit in Billing, or wait for the next month." };
  }
  if (error.status === 429) {
    return {
      kind: 'limit',
      title: 'Usage allowance reached, or too many runs in a row',
      detail: "Nothing was run. Wait a minute and try again; if it persists, the tenant's monthly allowance for this kind of work is used up.",
    };
  }

  const findings = findingsOf(body.findings);
  if (findings.length) return { kind: 'findings', findings, title: 'The agent cannot run with this input', detail: '' };

  const missing = strings(body.missingVariables);
  if (missing.length) {
    return { kind: 'problems', items: missing, title: 'Prompt values are missing', detail: 'Fill in a value for each of these and run again.' };
  }
  const problems = [...strings(body.problems), ...strings(body.findings)];
  if (problems.length) return { kind: 'problems', items: problems, title: 'The input does not match what this agent accepts', detail: 'Fix these and run again.' };

  if (error.status === 404) return { kind: 'message', title: 'Nothing to run', detail: 'This agent has no live version, or it is no longer available. Activate a published version and try again.' };
  if (error.status === 422) return { kind: 'message', title: 'The agent could not use this input', detail: error.message };
  if (error.status >= 500) return { kind: 'message', title: 'The model could not be reached', detail: 'The run did not complete. Try again in a moment, or check the model on the Models screen.' };
  return { kind: 'message', title: 'The test run failed', detail: error.message };
}
