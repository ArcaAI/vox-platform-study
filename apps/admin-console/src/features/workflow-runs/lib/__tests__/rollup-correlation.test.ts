import { describe, expect, it } from 'vitest';
import { correlateRollups, correlateRollupsByExecution, loopIterationsFromEvents, correlateRollupsToGraphNodes } from '../rollup-correlation';
import type { RunNodeRollup, WorkflowGraphNode } from '../../api/types';

function rollup(overrides: Partial<RunNodeRollup> = {}): RunNodeRollup {
  return {
    nodeType: 'interpreter.noop',
    order: 0,
    status: 'OK',
    startedAt: '2026-08-16T10:00:00.000Z',
    endedAt: '2026-08-16T10:00:01.000Z',
    durationMs: 1000,
    errorCode: null,
    attemptSeqs: [0],
    attemptCount: 1,
    attemptGroupingIsDerived: true,
    nodeId: null,
    ...overrides,
  };
}

describe('correlateRollupsToGraphNodes', () => {
  it('matches a single node of a type to its single rollup group', () => {
    const nodes: WorkflowGraphNode[] = [{ id: 'n1', type: 'interpreter.noop' }];
    const map = correlateRollupsToGraphNodes(nodes, [rollup()]);
    expect(map.get('n1')).toMatchObject({ nodeType: 'interpreter.noop' });
  });

  it('zips repeated-type rollups onto repeated-type nodes in authored/run order', () => {
    const nodes: WorkflowGraphNode[] = [
      { id: 'first', type: 'interpreter.noop' },
      { id: 'second', type: 'interpreter.noop' },
    ];
    const rollups = [rollup({ order: 0, attemptSeqs: [0] }), rollup({ order: 1, attemptSeqs: [5] })];
    const map = correlateRollupsToGraphNodes(nodes, rollups);
    expect(map.get('first')?.attemptSeqs).toEqual([0]);
    expect(map.get('second')?.attemptSeqs).toEqual([5]);
  });

  it('leaves a rollup unmatched (not guessed) when there are more occurrences than authored nodes of that type', () => {
    const nodes: WorkflowGraphNode[] = [{ id: 'only', type: 'interpreter.noop' }];
    const rollups = [rollup({ order: 0, attemptSeqs: [0] }), rollup({ order: 1, attemptSeqs: [9] })];
    const map = correlateRollupsToGraphNodes(nodes, rollups);
    expect(map.size).toBe(1);
    expect(map.get('only')?.attemptSeqs).toEqual([0]);
  });

  it('ignores a rollup whose node type is absent from the pinned graph entirely', () => {
    const nodes: WorkflowGraphNode[] = [{ id: 'n1', type: 'interpreter.passthrough' }];
    const map = correlateRollupsToGraphNodes(nodes, [rollup({ nodeType: 'interpreter.noop' })]);
    expect(map.size).toBe(0);
  });

  it('sorts by `order` before zipping, independent of input array order', () => {
    const nodes: WorkflowGraphNode[] = [
      { id: 'first', type: 'interpreter.noop' },
      { id: 'second', type: 'interpreter.noop' },
    ];
    const rollups = [rollup({ order: 1, attemptSeqs: [5] }), rollup({ order: 0, attemptSeqs: [0] })];
    const map = correlateRollupsToGraphNodes(nodes, rollups);
    expect(map.get('first')?.attemptSeqs).toEqual([0]);
    expect(map.get('second')?.attemptSeqs).toEqual([5]);
  });
});

describe('correlateRollupsByExecution (F-04 — nodeId order from the protocol-v2 trace)', () => {
  const nodes: WorkflowGraphNode[] = [
    { id: 'summary', type: 'core.agent' },
    { id: 'triage', type: 'core.agent' },
  ];

  it('does not swap two same-type nodes when the run executed them out of authored order', () => {
    const rollups = [rollup({ nodeType: 'core.agent', order: 0, status: 'ERROR' }), rollup({ nodeType: 'core.agent', order: 1, status: 'OK' })];
    // The run touched `triage` first, then `summary` — the authored order is the opposite.
    const map = correlateRollupsByExecution(nodes, rollups, ['triage', 'summary']);
    expect(map.get('triage')?.status).toBe('ERROR');
    expect(map.get('summary')?.status).toBe('OK');
    // The authored-order zip would have attached the ERROR to `summary`.
    expect(correlateRollupsToGraphNodes(nodes, rollups).get('summary')?.status).toBe('ERROR');
  });

  it('leaves a rollup unmatched when no executed node has its type', () => {
    const map = correlateRollupsByExecution(nodes, [rollup({ nodeType: 'core.loop' })], ['triage']);
    expect(map.size).toBe(0);
  });
});

describe('loopIterationsFromEvents (F-22)', () => {
  const frame = (nodeId: string, iteration: number) => ({ type: 'workflow.loop.iteration', payload: { nodeId, iteration } });
  it('reports the highest iteration seen for that node only', () => {
    expect(loopIterationsFromEvents([frame('loop', 1), frame('other', 9), frame('loop', 3)], 'loop')).toEqual({ current: 3, total: 3 });
  });
  it('is null when nothing was emitted', () => {
    expect(loopIterationsFromEvents([], 'loop')).toBeNull();
    expect(loopIterationsFromEvents([frame('loop', 1)], null)).toBeNull();
  });
});

describe('correlateRollups (TASK-1088 — exact nodeId first, heuristic only for old runs)', () => {
  const nodes: WorkflowGraphNode[] = [
    { id: 'a', type: 'core.agent' },
    { id: 'b', type: 'core.agent' },
  ];

  it('matches by nodeId exactly, even when the run executed the nodes out of authored order', () => {
    const rollups = [
      rollup({ nodeType: 'core.agent', order: 0, nodeId: 'b', attemptSeqs: [0] }),
      rollup({ nodeType: 'core.agent', order: 1, nodeId: 'a', attemptSeqs: [3] }),
    ];
    const map = correlateRollups(nodes, rollups, []);
    expect(map.get('b')?.attemptSeqs).toEqual([0]);
    expect(map.get('a')?.attemptSeqs).toEqual([3]);
  });

  it('ignores the execution order when nodeId is present', () => {
    const map = correlateRollups(nodes, [rollup({ nodeType: 'core.agent', nodeId: 'b' })], ['a', 'b']);
    expect(map.has('a')).toBe(false);
    expect(map.get('b')).toBeDefined();
  });

  it('does not guess for a nodeId absent from the graph', () => {
    expect(correlateRollups(nodes, [rollup({ nodeType: 'core.agent', nodeId: 'gone' })], []).size).toBe(0);
  });

  it('falls back to execution order when no rollup carries a nodeId (old runs)', () => {
    const rollups = [rollup({ nodeType: 'core.agent', order: 0 }), rollup({ nodeType: 'core.agent', order: 1 })];
    const map = correlateRollups(nodes, rollups, ['b', 'a']);
    expect(map.get('b')?.order).toBe(0);
    expect(map.get('a')?.order).toBe(1);
  });

  it('falls back to the authored-order zip when there is neither nodeId nor an execution trace', () => {
    const map = correlateRollups(nodes, [rollup({ nodeType: 'core.agent' })], []);
    expect(map.get('a')).toBeDefined();
  });

  it('keeps the fallback away from nodes already claimed by an exact match', () => {
    const rollups = [rollup({ nodeType: 'core.agent', order: 0, nodeId: 'a' }), rollup({ nodeType: 'core.agent', order: 1 })];
    const map = correlateRollups(nodes, rollups, []);
    expect(map.get('a')?.order).toBe(0);
    expect(map.get('b')?.order).toBe(1);
  });
});
