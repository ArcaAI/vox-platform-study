/**
 * TASK-1079 round 15 (lane K, item 2) — e2e r15 encounter 2: "I am also referring you for a treadmill
 * stress test next week" never reached the ledger, so neither the note nor the coverage check required
 * it. A referral — to a test, a clinic or a specialist — is an `order` fact, keyed by what it refers to.
 */
import { describe, expect, it } from 'vitest';
import { FACT_LEDGER_SYSTEM_PROMPT } from '../25-agents';

describe('fact-ledger instruction — referrals are orders', () => {
  it('names referrals among the facts to output', () => {
    expect(FACT_LEDGER_SYSTEM_PROMPT).toContain('plans, orders and referrals, follow-up');
  });

  it('says a referral is its own `order` fact keyed by what it refers to', () => {
    expect(FACT_LEDGER_SYSTEM_PROMPT).toContain(
      'ORDERS: every test, investigation or procedure the clinician orders or books, and every referral to a test, clinic or specialist, is its own fact of kind `order` keyed `order:<test, clinic or specialty>`, with `critical` true; it is never folded into a plan or follow-up fact.',
    );
  });

  it('carries no test literal and no ticket', () => {
    expect(FACT_LEDGER_SYSTEM_PROMPT).not.toMatch(/treadmill|stress test|TASK-\d+/i);
  });
});
