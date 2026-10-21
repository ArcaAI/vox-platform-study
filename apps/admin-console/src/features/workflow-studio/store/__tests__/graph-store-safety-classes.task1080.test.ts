/**
 * TASK-1080 F-11 — node safety classes come from the registry. When the registry changes after the
 * graph is open (a refetch), every node follows it — without marking the graph dirty or losing edits.
 */
import { describe, expect, it } from 'vitest';
import { createGraphStore } from '../create-graph-store';

const node = (id: string, type: string, safetyClasses: string[] = []) => ({ id, type, position: { x: 0, y: 0 }, safetyClasses, config: {} });

describe('applySafetyClasses', () => {
  it('re-derives each node’s classes from the registry and stays clean', () => {
    const store = createGraphStore();
    store.getState().hydrate([node('a', 'core.agent'), node('b', 'core.note', ['annotation'])], []);
    store.getState().applySafetyClasses(new Map([['core.agent', ['external']]]));
    const state = store.getState();
    expect(state.nodes.map((n) => n.safetyClasses)).toEqual([['external'], ['annotation']]);
    expect(state.dirty).toBe(false);
    expect(state.baseline?.nodes[0]?.safetyClasses).toEqual(['external']);
  });

  it('keeps unsaved edits and their dirty state', () => {
    const store = createGraphStore();
    store.getState().hydrate([node('a', 'core.agent')], []);
    store.getState().moveNode('a', { x: 50, y: 50 });
    store.getState().applySafetyClasses(new Map([['core.agent', ['external']]]));
    const state = store.getState();
    expect(state.dirty).toBe(true);
    expect(state.nodes[0]).toMatchObject({ position: { x: 50, y: 50 }, safetyClasses: ['external'] });
  });

  it('is a no-op (same state object) when nothing changes', () => {
    const store = createGraphStore();
    store.getState().hydrate([node('a', 'core.agent', ['external'])], []);
    const before = store.getState().nodes;
    store.getState().applySafetyClasses(new Map([['core.agent', ['external']]]));
    expect(store.getState().nodes).toBe(before);
  });
});
