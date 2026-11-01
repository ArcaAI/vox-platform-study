/** TASK-1114 — the inspector's PHI mask keeps run structure readable and hides values. */
import { describe, expect, it } from 'vitest';
import { maskPayload, maskText, PHI_MASK, toDisplayJson } from '../mask';

describe('maskPayload', () => {
  it('keeps model.response structure and hides free values', () => {
    const masked = maskPayload({
      seq: 9,
      type: 'model.response',
      data: { outcome: 'ok', finishReason: 'stop', ttftMs: 410, requestId: 'req_2', costEstimate: { amount: 0.004, currency: 'USD' }, text: 'Patient said X' },
    });
    expect(masked).toEqual({
      seq: 9,
      type: 'model.response',
      data: { outcome: 'ok', finishReason: 'stop', ttftMs: 410, requestId: 'req_2', costEstimate: { amount: 0.004, currency: 'USD' }, text: PHI_MASK },
    });
  });

  it('masks bound values but not their labels', () => {
    expect(maskPayload({ inputs: [{ input: 'transcript', value: 'secret', phiClass: 'PHI' }] })).toEqual({ inputs: [{ input: 'transcript', value: PHI_MASK, phiClass: 'PHI' }] });
  });

  it('reveals only on request and describes masked text by length', () => {
    expect(toDisplayJson({ value: 'secret' })).not.toContain('secret');
    expect(toDisplayJson({ value: 'secret' }, true)).toContain('secret');
    expect(maskText('abcd')).toBe(`${PHI_MASK} masked (4 chars)`);
  });

  it('masks every leaf inside a payload subtree, whatever its key (review PHI-3)', () => {
    const masked = maskPayload({ seq: 4, type: 'output.data', data: { field: 'summary', value: { patient: { name: 'Ada' }, message: 'chest pain', label: 'HIV', status: 'x' } } });
    expect(masked).toEqual({ seq: 4, type: 'output.data', data: { field: 'summary', value: { patient: { name: PHI_MASK }, message: PHI_MASK, label: PHI_MASK, status: PHI_MASK } } });
    expect(JSON.stringify(masked)).not.toMatch(/Ada|chest pain|HIV/);
  });

  it('masks a resync snapshot.outputs, a result value, transcript text and error detail at any depth', () => {
    const masked = maskPayload({
      type: 'run.resync',
      data: { reason: 'gap', snapshot: { status: 'FAILED', lastSeq: 9, nodes: { n1: { status: 'failed' } }, outputs: { n1: { text: 'Ada', meta: { code: 'C50' } } }, result: { kind: 'inline', value: { name: 'Ada' } } } },
    }) as { data: { reason: string; snapshot: Record<string, unknown> } };
    expect(masked.data.reason).toBe('gap');
    expect(masked.data.snapshot.status).toBe('FAILED');
    expect(masked.data.snapshot.nodes).toEqual({ n1: { status: 'failed' } });
    expect(masked.data.snapshot.outputs).toEqual({ n1: { text: PHI_MASK, meta: { code: PHI_MASK } } });
    expect(JSON.stringify(masked)).not.toContain('Ada');
    expect(JSON.stringify(maskPayload({ error: { code: 'X', message: 'm', detail: { name: 'Ada' } } }))).not.toContain('Ada');
    expect(maskPayload({ fields: [{ path: 'patient.name', phiClass: 'PHI', value: { name: 'Ada' } }] })).toEqual({ fields: [{ path: 'patient.name', phiClass: 'PHI', value: { name: PHI_MASK } }] });
  });

  it('masks a whole value as payload on request (keys are not run structure)', () => {
    expect(maskPayload({ message: 'chest pain', status: 'ok' }, undefined, true)).toEqual({ message: PHI_MASK, status: PHI_MASK });
    expect(toDisplayJson({ label: 'HIV' }, false, { payload: true })).not.toContain('HIV');
  });
});
