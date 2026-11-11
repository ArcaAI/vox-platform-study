/**
 * TASK-1177 AC-9 — a workflow that names a fact-ledger extractor (`graph.settings.factLedger.
 * extractorAgentSlug`) publishes only when that agent is a published, active TEXT_GENERATION agent
 * in the tenant: a run-time failure becomes an authoring-time refusal.
 */
import { describe, expect, it } from 'vitest';
import { FACT_LEDGER_EXTRACTOR_UNAVAILABLE, factLedgerExtractorSlugOf, factLedgerPublishFindings } from '../publish-fact-ledger';

const graph = (factLedger?: Record<string, unknown>) =>
  ({ version: 1, nodes: [], edges: [], settings: { connections: [], sources: ['consultation'], ...(factLedger ? { factLedger } : {}) } }) as never;

describe('factLedgerExtractorSlugOf', () => {
  it('is the trimmed slug, or null when none is named', () => {
    expect(factLedgerExtractorSlugOf(graph({ extractorAgentSlug: ' long-ledger ' }))).toBe('long-ledger');
    expect(factLedgerExtractorSlugOf(graph({ mode: 'off' }))).toBeNull();
    expect(factLedgerExtractorSlugOf(graph())).toBeNull();
    expect(factLedgerExtractorSlugOf({ version: 1, nodes: [], edges: [] } as never)).toBeNull();
  });
});

describe('factLedgerPublishFindings', () => {
  it('no slug named: nothing to check', () => {
    expect(factLedgerPublishFindings(graph({ mode: 'off' }), null)).toEqual([]);
  });

  it('a published TEXT_GENERATION agent passes', () => {
    expect(factLedgerPublishFindings(graph({ extractorAgentSlug: 'long-ledger' }), { task: 'TEXT_GENERATION' })).toEqual([]);
  });

  it('a missing agent blocks publish, pointing at the setting', () => {
    expect(factLedgerPublishFindings(graph({ extractorAgentSlug: 'gone' }), null)).toEqual([
      expect.objectContaining({
        severity: 'ERROR',
        nodeId: null,
        path: '/settings/factLedger/extractorAgentSlug',
        code: FACT_LEDGER_EXTRACTOR_UNAVAILABLE,
        message: expect.stringContaining('gone'),
      }),
    ]);
  });

  it('an agent of another task blocks publish', () => {
    const [finding] = factLedgerPublishFindings(graph({ extractorAgentSlug: 'asr' }), { task: 'SPEECH_TO_TEXT' });
    expect(finding).toMatchObject({ severity: 'ERROR', code: FACT_LEDGER_EXTRACTOR_UNAVAILABLE });
    expect(finding!.message).toContain('SPEECH_TO_TEXT');
  });

  it('agents not read (repository unwired): skipped, never a false refusal', () => {
    expect(factLedgerPublishFindings(graph({ extractorAgentSlug: 'long-ledger' }), undefined)).toEqual([]);
  });
});
