/**
 * TASK-1092 w6d — the settings dialog carries the workflow's case-note add-ons
 * (`graph.settings.noteAddons`). "Today's Recorded Facts" is ON unless the settings say
 * `recordedFacts: false`; only OFF is written, so a workflow that keeps the default keeps its graph.
 */
import { describe, expect, it } from 'vitest';
import type { WorkflowSettings } from '@arcaai/workflow-contract';
import type { GraphStoreNode } from '../../store/types';
import { settingsDraftOf, toWorkflowSettings } from '../settings-model';

const nodes: GraphStoreNode[] = [{ id: 't', type: 'core.trigger', position: { x: 0, y: 0 }, safetyClasses: [], config: {} }];
const settings = (extra: Record<string, unknown> = {}) =>
  ({ connections: ['api'], sources: ['consultation'], ...extra }) as unknown as WorkflowSettings;

describe('settings model — the Recorded Facts add-on', () => {
  it('is on when the settings never mention it, and when there are no settings at all', () => {
    expect(settingsDraftOf(nodes, settings()).recordedFacts).toBe(true);
    expect(settingsDraftOf(nodes, undefined).recordedFacts).toBe(true);
    expect(settingsDraftOf(nodes, settings({ noteAddons: {} })).recordedFacts).toBe(true);
  });

  it('is off only when the settings say recordedFacts: false', () => {
    expect(settingsDraftOf(nodes, settings({ noteAddons: { recordedFacts: false } })).recordedFacts).toBe(false);
  });

  it('writes noteAddons only when the add-on is off', () => {
    const on = settingsDraftOf(nodes, settings());
    expect(toWorkflowSettings(on)).toEqual({ connections: ['api'], sources: ['consultation'] });
    expect(toWorkflowSettings({ ...on, recordedFacts: false })).toEqual({
      connections: ['api'],
      sources: ['consultation'],
      noteAddons: { recordedFacts: false },
    });
  });
});
