/**
 * TASK-1102 W3 — the consultation-side personalization surface: `open` with a department and a
 * template choice, `generateSummary({ documentTemplateSlug })`, the three per-consultation reads,
 * and the set-aware workflow picker.
 */

import { describe, expect, it, vi } from 'vitest';

import { Transport } from '../../core/transport';
import { ConsultationHandle, type ConsultationHandleDeps } from '../consultation-handle';
import { ConsultationsResource } from '../consultations';

const BASE = 'http://localhost:8868';
const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function gateway(routes: Record<string, (body: unknown) => Response>) {
  const calls: Array<{ method: string; path: string; body: unknown }> = [];
  const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    const path = url.slice(`${BASE}/api/v1/`.length);
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ method, path, body });
    const responder = routes[`${method} ${path.split('?')[0]}`];
    if (!responder) throw new Error(`unexpected ${method} ${path}`);
    return responder(body);
  });
  const transport = new Transport({ baseUrl: BASE, apiKey: 'k', fetch: fetchImpl, maxRetries: 0 });
  return { transport, calls, fetchImpl };
}

const OPENED = { id: 'c1', patientId: 'p1', status: 'OPEN', processing: 'IDLE', version: 2 };

function handleOver(transport: Transport) {
  return new ConsultationHandle(
    OPENED as never,
    { transport, stt: {} as never, fetch: vi.fn(), sleep: async () => undefined, random: () => 0.5 } as ConsultationHandleDeps,
  );
}

describe('consultations.open — department and template choice', () => {
  it('sends departmentId and documentTemplateSlug in the body', async () => {
    const { transport, calls } = gateway({ 'POST consultations/open': () => json(200, OPENED) });
    await new ConsultationsResource(transport).open({ patientId: 'p1', departmentId: 'dep-1', documentTemplateSlug: 'surg_soap_new_visit' });
    expect(calls[0]?.body).toMatchObject({ patientId: 'p1', departmentId: 'dep-1', documentTemplateSlug: 'surg_soap_new_visit' });
  });

  it('sends documentTemplateSlug: null verbatim (clears an earlier choice) and omits it when absent', async () => {
    const { transport, calls } = gateway({ 'POST consultations/open': () => json(200, OPENED) });
    const resource = new ConsultationsResource(transport);
    await resource.open({ patientId: 'p1', documentTemplateSlug: null });
    await resource.open({ patientId: 'p1' });
    expect(calls[0]?.body).toHaveProperty('documentTemplateSlug', null);
    expect(calls[1]?.body).not.toHaveProperty('documentTemplateSlug');
  });
});

describe('handle.generateSummary — sticky template choice', () => {
  const routes = { 'POST consultations/c1/summary/async': () => json(200, { jobId: 'j1', status: 'pending' }) };

  it('a string sets the choice', async () => {
    const { transport, calls } = gateway(routes);
    await handleOver(transport).generateSummary({ documentTemplateSlug: 'surg_soap_new_visit' });
    expect(calls[0]?.body).toMatchObject({ documentTemplateSlug: 'surg_soap_new_visit' });
  });

  it('null clears it', async () => {
    const { transport, calls } = gateway(routes);
    await handleOver(transport).generateSummary({ documentTemplateSlug: null });
    expect(calls[0]?.body).toHaveProperty('documentTemplateSlug', null);
  });

  it('absent leaves the sticky choice alone (field not sent)', async () => {
    const { transport, calls } = gateway(routes);
    await handleOver(transport).generateSummary({ sectionKeys: ['plan'] });
    expect(calls[0]?.body).not.toHaveProperty('documentTemplateSlug');
    expect(calls[0]?.body).toMatchObject({ sectionKeys: ['plan'] });
  });
});

describe('handle personalization reads', () => {
  it('documentTemplate() GETs consultations/:id/document-template', async () => {
    const view = { slug: 'soap', resolvedFrom: 'default', resolvedVia: 'builtin' };
    const { transport, calls } = gateway({ 'GET consultations/c1/document-template': () => json(200, view) });
    await expect(handleOver(transport).documentTemplate()).resolves.toEqual(view);
    expect(calls[0]?.path).toBe('consultations/c1/document-template');
  });

  it('selectableDocumentTemplates() GETs the selectable set', async () => {
    const list = { data: [], departmentId: 'dep-1', overrideSlug: null };
    const { transport, calls } = gateway({ 'GET consultations/c1/document-templates/selectable': () => json(200, list) });
    await expect(handleOver(transport).selectableDocumentTemplates()).resolves.toEqual(list);
    expect(calls[0]?.path).toBe('consultations/c1/document-templates/selectable');
  });

  it('writingStyle() GETs provenance only', async () => {
    const prov = { resolvedFrom: 'department', profileKind: 'house', profileId: 'x', styleApplied: true, rulesApplied: false };
    const { transport, calls } = gateway({ 'GET consultations/c1/writing-style': () => json(200, prov) });
    await expect(handleOver(transport).writingStyle()).resolves.toEqual(prov);
    expect(calls[0]?.path).toBe('consultations/c1/writing-style');
  });
});

describe('consultations.listWorkflows — the set-aware picker', () => {
  const LIST = {
    data: [
      { slug: 'surg_a', name: 'A', description: null, isTenantDefault: false, tier: 'department', isDefault: true },
      { slug: 'gen', name: 'G', description: null, isTenantDefault: true, tier: 'tenant', isDefault: true },
    ],
  };

  it('GETs consultations/workflows?departmentId= and returns tier + isDefault', async () => {
    const { transport, calls } = gateway({ 'GET consultations/workflows': () => json(200, LIST) });
    const result = await new ConsultationsResource(transport).listWorkflows({ departmentId: 'dep-1' });
    expect(calls[0]?.path).toBe('consultations/workflows?departmentId=dep-1');
    expect(result.data[0]).toMatchObject({ tier: 'department', isDefault: true });
  });

  it('sends no query when no department is named (the caller default department applies)', async () => {
    const { transport, calls } = gateway({ 'GET consultations/workflows': () => json(200, LIST) });
    await new ConsultationsResource(transport).listWorkflows();
    expect(calls[0]?.path).toBe('consultations/workflows');
  });
});
