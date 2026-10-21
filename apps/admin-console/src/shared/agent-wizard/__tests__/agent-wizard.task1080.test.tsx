/**
 * TASK-1080 C1 #22 #23 #24 #39 — the agent wizard: switching task asks before wiping the answers
 * that belong to the old task, the slug says what is wrong with it, "Create draft and test" lands
 * on the Test tab, and a save compares against the draft's OWN version (never a fresh read).
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import type { Agent, AgentLineage } from '@/features/agents/api';
import { AgentWizard, INITIAL_WIZARD_STATE, slugify, taskSwitchLoses } from '../agent-wizard';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

function agent(overrides: Partial<Agent> = {}): Agent {
  return {
    id: 'a-v2', tenantId: 't', slug: 'clinic-summary', name: 'Clinic summary', description: null, task: 'TEXT_GENERATION', versionNumber: 2,
    parentVersionId: null, sourceAgentId: null, sourceTenantId: null, sourceSlug: null, sourceVersionNumber: null, status: 'PUBLISHED', isActive: true,
    modelId: 'm-1', contextSchemaId: null, contextSchemaVersionNumber: null, modelSlug: 'gemma', fallbacks: [],
    instruction: { promptTemplateId: 'tpl-1', promptVersionNumber: 3, documentTemplate: { slug: 'soap' } },
    parameters: { generation: { temperature: 0.2, topP: 0.9 } }, inputSchema: null, outputSchema: null, tools: null, compiledConfig: null,
    compiledConfigChecksum: null, validationReport: null, validatedAt: null, publishedAt: null, deprecatedAt: null, resourceStatus: 'ENABLED',
    tags: ['dept:cardiology'], createdAt: '2026-09-01T10:00:00.000Z', updatedAt: '2026-09-01T10:00:00.000Z', createdBy: null, updatedBy: null, version: 1,
    ...overrides,
  };
}

const LINEAGE: AgentLineage = {
  slug: 'clinic-summary', name: 'Clinic summary', task: 'TEXT_GENERATION', versionCount: 2, latestVersionNumber: 2, deprecatedCount: 0,
  active: { id: 'a-v2', versionNumber: 2, publishedAt: null, publishedBy: null, modelSlug: 'gemma', compiledConfigChecksum: null },
  draft: null, assignment: { tenantDefault: false, departmentCount: 0, selectorCount: 0 }, origin: { sourceTenantId: null, sourceSlug: null },
  tags: [], updatedAt: '2026-09-01T10:00:00.000Z',
};

const MODEL = {
  id: 'm-1', slug: 'gemma', name: 'Gemma', description: null, taskType: 'TEXT_GENERATION', providerId: 'hope', provider: 'lm-studio', providerClass: 'engine-served',
  readiness: 'ready', readinessCheckedAt: null, readinessDetail: null, usable: true, unusableReason: null,
  capabilities: { supportsTools: false, supportsVision: false, supportsAttachments: false, voices: [], supportedGenerationParams: ['temperature', 'maxTokens'] },
};
const TEMPLATE = { id: 'tpl-1', name: 'SOAP note', status: 'APPROVED', category: 'SUMMARY', approvedVersionNumber: 3, currentVersionNumber: 3, declaredVariables: [] };

interface Call { method: string; url: string; body: unknown; ifMatch?: string | null }
let calls: Call[];
let publishResponse: () => Response | Promise<Response>;

beforeEach(() => {
  calls = [];
  publishResponse = () => Response.json(agent({ id: 'a-v3', versionNumber: 3, status: 'PUBLISHED', isActive: false }));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, url, body, ifMatch: new Headers(init?.headers).get('if-match') });
      const json = (value: unknown, headers: Record<string, string> = {}) => Response.json(value, { headers });
      if (url.includes('auth/session')) return json({ user: { id: 'u', roles: [] }, effectiveIsElevated: false, isElevated: false });
      if (url.includes('ai-models/catalogue')) return json({ providers: [{ id: 'hope', group: 'hope', name: 'Hope provider', providerClass: null, usable: true, reason: null, modelCount: 1 }], models: [MODEL] });
      if (url.includes('admin/agents/lineages')) return json({ data: [LINEAGE], count: 1, page: 1, limit: 5 });
      if (url.includes('admin/agents/a-v2/versions') && method === 'POST') return json(agent({ id: 'a-v3', versionNumber: 3, status: 'DRAFT', isActive: false, publishedAt: null }));
      if (url.includes('admin/agents/a-v2/versions')) return json([agent()]);
      if (url.endsWith('admin/agents/a-v3') && method === 'GET') return json(agent({ id: 'a-v3', versionNumber: 3, status: 'DRAFT', isActive: false, version: 7 }), { ETag: '"7"' });
      if (url.endsWith('admin/agents/a-v3') && method === 'PATCH') return json(agent({ id: 'a-v3', versionNumber: 3, status: 'DRAFT', isActive: false, version: 2, parameters: (body as { parameters: Record<string, unknown> }).parameters }), { ETag: '"2"' });
      if (url.endsWith('admin/agents/a-v3/publish')) return publishResponse();
      if (url.includes('admin/prompt-templates/')) return json(TEMPLATE);
      if (url.includes('admin/prompt-templates')) return json({ data: [TEMPLATE] });
      if (url.includes('admin/document-templates')) return json([{ id: 'dt', name: 'SOAP layout', slug: 'soap', status: 'APPROVED', pinnedVersionNumber: 2, isDefault: true }]);
      if (url.includes('admin/consultation-context-schemas')) return json([]);
      return json([]);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function openEditor() {
  await screen.findByRole('list', { name: 'Steps' });
  await screen.findByLabelText('Model');
  return screen.getByRole('dialog');
}

describe('slug (#23)', () => {
  it('slugify never ends with a separator, even when it cuts at 80 characters', () => {
    expect(slugify('Clinic summary -')).toBe('clinic-summary');
    const long = slugify(`${'a'.repeat(79)} b`);
    expect(long.endsWith('-')).toBe(false);
    expect(long.length).toBeLessThanOrEqual(80);
  });

  it('marks an invalid slug and says why, inline', async () => {
    renderWithProviders(<AgentWizard open onOpenChange={() => undefined} onCreated={() => undefined} />);
    const slug = await screen.findByLabelText(/^Slug/);
    fireEvent.change(slug, { target: { value: 'bad-' } });
    expect(slug.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText(/must start and end with a letter or digit/i)).toBeTruthy();
  });
});

describe('task switch (#22)', () => {
  it('only a state with task-specific answers is at risk', () => {
    expect(taskSwitchLoses(INITIAL_WIZARD_STATE)).toBe(false);
    expect(taskSwitchLoses({ ...INITIAL_WIZARD_STATE, modelId: 'm-1' })).toBe(true);
    expect(taskSwitchLoses({ ...INITIAL_WIZARD_STATE, parameters: { generation: { temperature: 0.4 } } })).toBe(true);
  });
});

describe('edit mode (#24 #39)', () => {
  it('"Save draft and test" saves against the draft\'s own version and asks to open the Test tab', async () => {
    const onCreated = vi.fn();
    renderWithProviders(<AgentWizard open onOpenChange={() => undefined} onCreated={onCreated} edit={{ slug: 'clinic-summary', versionNumber: 2 }} offerTest />);
    const wizard = await openEditor();
    fireEvent.click(within(wizard).getByRole('button', { name: 'Next' }));
    fireEvent.change(await screen.findByLabelText('Temperature'), { target: { value: '0.5' } });
    fireEvent.click(within(wizard).getByRole('button', { name: 'Next' }));
    fireEvent.click(await within(wizard).findByRole('button', { name: 'Save draft and test' }));

    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    expect(onCreated.mock.calls[0][1]).toMatchObject({ published: false, openTest: true });
    const patch = calls.find((call) => call.method === 'PATCH');
    expect(patch?.ifMatch).toBe('"1"');
  });
});
