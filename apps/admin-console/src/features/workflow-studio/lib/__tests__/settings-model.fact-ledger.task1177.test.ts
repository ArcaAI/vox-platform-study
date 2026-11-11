/**
 * TASK-1177 — the settings dialog carries the workflow's fact-ledger opinion
 * (`graph.settings.factLedger`: `{ mode?: on|off|inherit, extractorAgentSlug? }`). `inherit` (the
 * tenant's setting decides) and the built-in extractor are the defaults and are never written, so a
 * workflow that keeps them keeps its graph byte-identical.
 */
import { describe, expect, it } from 'vitest';
import type { WorkflowSettings } from '@arcaai/workflow-contract';
import type { GraphStoreNode } from '../../store/types';
import { settingsDraftOf, toWorkflowSettings } from '../settings-model';

const nodes: GraphStoreNode[] = [{ id: 't', type: 'core.trigger', position: { x: 0, y: 0 }, safetyClasses: [], config: {} }];
const settings = (extra: Record<string, unknown> = {}) =>
  ({ connections: ['api'], sources: ['consultation'], ...extra }) as unknown as WorkflowSettings;

describe('settings model — the fact ledger', () => {
  it('reads inherit and no extractor when the settings never mention it', () => {
    expect(settingsDraftOf(nodes, settings())).toMatchObject({ factLedgerMode: 'inherit', factLedgerAgentSlug: null });
    expect(settingsDraftOf(nodes, undefined)).toMatchObject({ factLedgerMode: 'inherit', factLedgerAgentSlug: null });
  });

  it('reads the stored mode and extractor', () => {
    expect(settingsDraftOf(nodes, settings({ factLedger: { mode: 'off', extractorAgentSlug: 'long-ledger' } }))).toMatchObject({
      factLedgerMode: 'off',
      factLedgerAgentSlug: 'long-ledger',
    });
  });

  it('writes factLedger only when it differs from the defaults', () => {
    const base = settingsDraftOf(nodes, settings());
    expect(toWorkflowSettings(base)).toEqual({ connections: ['api'], sources: ['consultation'] });
    expect(toWorkflowSettings({ ...base, factLedgerMode: 'off' })).toEqual({
      connections: ['api'],
      sources: ['consultation'],
      factLedger: { mode: 'off' },
    });
    expect(toWorkflowSettings({ ...base, factLedgerAgentSlug: 'long-ledger' })).toEqual({
      connections: ['api'],
      sources: ['consultation'],
      factLedger: { extractorAgentSlug: 'long-ledger' },
    });
  });
});
