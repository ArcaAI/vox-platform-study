/**
 * TASK-1183 (issue #104) — the settings dialog carries the workflow's inline-citations opinion
 * (`graph.settings.citations`: `{ mode?: on|off|inherit }`). `inherit` (the note agent, then the
 * tenant decide) is the default and is never written, so a workflow that keeps it keeps its graph
 * byte-identical.
 */
import { describe, expect, it } from 'vitest';
import type { WorkflowSettings } from '@arcaai/workflow-contract';
import type { GraphStoreNode } from '../../store/types';
import { settingsDraftOf, toWorkflowSettings } from '../settings-model';

const nodes: GraphStoreNode[] = [{ id: 't', type: 'core.trigger', position: { x: 0, y: 0 }, safetyClasses: [], config: {} }];
const settings = (extra: Record<string, unknown> = {}) =>
  ({ connections: ['api'], sources: ['consultation'], ...extra }) as unknown as WorkflowSettings;

describe('settings model — source citations', () => {
  it('reads inherit when the settings never mention it, or hold an unknown mode', () => {
    expect(settingsDraftOf(nodes, settings())).toMatchObject({ citationsMode: 'inherit' });
    expect(settingsDraftOf(nodes, undefined)).toMatchObject({ citationsMode: 'inherit' });
    expect(settingsDraftOf(nodes, settings({ citations: { mode: 'never' } }))).toMatchObject({ citationsMode: 'inherit' });
  });

  it('reads the stored mode', () => {
    expect(settingsDraftOf(nodes, settings({ citations: { mode: 'off' } }))).toMatchObject({ citationsMode: 'off' });
  });

  it('writes citations only when it is not inherit', () => {
    const base = settingsDraftOf(nodes, settings());
    expect(toWorkflowSettings(base)).toEqual({ connections: ['api'], sources: ['consultation'] });
    expect(toWorkflowSettings({ ...base, citationsMode: 'off' })).toEqual({ connections: ['api'], sources: ['consultation'], citations: { mode: 'off' } });
    expect(toWorkflowSettings({ ...base, citationsMode: 'on' })).toEqual({ connections: ['api'], sources: ['consultation'], citations: { mode: 'on' } });
  });
});
