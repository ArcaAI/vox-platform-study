// TASK-1177 AC-8/AC-12 — the fact-ledger switch and its two tuning knobs.
//  - `consultation.factLedger.enabled` — the switch: a boolean a platform admin sets as the SYSTEM
//    default and a tenant admin overrides for the tenant (tenant → SYSTEM → on). `global-kv` has no
//    department scope (Phase 2 finding 2); a department differs through its assigned workflow.
//  - `consultation.note.ledger.waitSeconds` / `.chunkInputTokens` — opened to tenants (were
//    platform-only), following the safety-check wait precedent in the same file.
import { describe, expect, it } from 'vitest';
import { HOPE_SETTINGS_REGISTRY } from '../registry';
import {
  NOTE_COMPOSITION_DEFAULTS,
  NOTE_FACT_LEDGER_ENABLED_KEY,
  NOTE_LEDGER_CHUNK_INPUT_TOKENS_KEY,
  NOTE_LEDGER_WAIT_SECONDS_KEY,
} from '../descriptors/consultation-note-composition.descriptors';
import { FACT_LEDGER_ENABLED_KEY } from '../../consultation/fact-ledger/fact-ledger-policy';
import { FACT_LEDGER_CHUNK_INPUT_TOKENS_KEY } from '../../consultation/fact-ledger/fact-ledger.service';

describe('TASK-1177 — fact-ledger settings', () => {
  it('the switch is a tenant-overridable global-kv boolean, on by default, never an outage', () => {
    expect(NOTE_FACT_LEDGER_ENABLED_KEY).toBe('consultation.factLedger.enabled');
    expect(FACT_LEDGER_ENABLED_KEY).toBe(NOTE_FACT_LEDGER_ENABLED_KEY);
    const d = HOPE_SETTINGS_REGISTRY.getOrThrow(NOTE_FACT_LEDGER_ENABLED_KEY);
    expect(d.tier).toBe('global-kv');
    expect(d.dataType).toBe('boolean');
    expect(d.default).toBe(true);
    expect(NOTE_COMPOSITION_DEFAULTS.factLedgerEnabled).toBe(true);
    expect(d.maxScope).toBe('tenant');
    expect(d.globalOnly).toBe(false);
    expect(d.failMode).toBe('open-to-default');
    expect(d.consumedBy).toBeUndefined();
  });

  it.each([NOTE_LEDGER_WAIT_SECONDS_KEY, NOTE_LEDGER_CHUNK_INPUT_TOKENS_KEY])('%s is open to a tenant admin', (key) => {
    const d = HOPE_SETTINGS_REGISTRY.getOrThrow(key);
    expect(d.maxScope).toBe('tenant');
    expect(d.globalOnly).toBe(false);
    expect(d.consumedBy).toBeUndefined();
  });

  it('the producer reads the declared chunk key', () => {
    expect(FACT_LEDGER_CHUNK_INPUT_TOKENS_KEY).toBe(NOTE_LEDGER_CHUNK_INPUT_TOKENS_KEY);
  });

  it('the switch description says what off means for a long consultation', () => {
    const d = HOPE_SETTINGS_REGISTRY.getOrThrow(NOTE_FACT_LEDGER_ENABLED_KEY);
    expect(d.description).toMatch(/only when a note does not fit/i);
  });
});
