/** TASK-1094 M10 — a caller can never claim an AUTHORED system prompt through the text proxy. */
import { describe, expect, it } from 'vitest';
import { stripCallerGovernance } from '../system-prompt-deprecation';

describe('stripCallerGovernance — system_trust (TASK-1094)', () => {
  it('deletes every spelling of system_trust and of system_governance', () => {
    const body: Record<string, unknown> = {
      prompt: 'p',
      system_prompt: 's',
      system_trust: 'authored',
      systemTrust: 'authored',
      SYSTEM_TRUST: 'authored',
      system_governance: {},
    };
    stripCallerGovernance(body);
    expect(body).toEqual({ prompt: 'p', system_prompt: 's' });
  });
});
