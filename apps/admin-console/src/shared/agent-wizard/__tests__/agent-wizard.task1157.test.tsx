/**
 * TASK-1157 AC-21 / AC-22 / AC-4 — the shared agent wizard: the Review step names the document
 * template (not its slug); switching task clears the chosen template; and saving an agent that
 * holds composable fragments as another instruction source asks before replacing them.
 * fetch is stubbed at the network boundary.
 */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import { setTemplateEditorValue } from '@/test/template-editor';
import type { Agent, AgentLineage } from '@/features/agents/api';
import { AgentWizard } from '../agent-wizard';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));

function agent(overrides: Partial<Agent> = {}): Agent {
  return {
    id: 'a-v2', tenantId: 't', slug: 'clinic-summary', name: 'Clinic summary', description: null, task: 'TEXT_GENERATION', versionNumber: 2,
    parentVersionId: null, sourceAgentId: null, sourceTenantId: null, sourceSlug: null, sourceVersionNumber: null, status: 'PUBLISHED', isActive: true,
    modelId: 'm-1', contextSchemaId: null, contextSchemaVersionNumber: null, modelSlug: 'gemma', fallbacks: [],
    instruction: { promptTemplateId: 'tpl-1', promptVersionNumber: 3 },
    parameters: { generation: { temperature: 0.2 } }, inputSchema: null, outputSchema: null, tools: null, compiledConfig: null,
    compiledConfigChecksum: null, validationReport: null, validatedAt: null, publishedAt: null, deprecatedAt: null, resourceStatus: 'ENABLED',
    tags: [], createdAt: '2026-09-01T10:00:00.000Z', updatedAt: '2026-09-01T10:00:00.000Z', createdBy: null, updatedBy: null, version: 1,
    ...overrides,
  };
}

const LINEAGE: AgentLineage = {
  slug: 'clinic-summary', name: 'Clinic summary', task: 'TEXT_GENERATION', versionCount: 2, latestVersionNumber: 2, deprecatedCount: 0,
  active: { id: 'a-v2', versionNumber: 2, publishedAt: null, publishedBy: null, modelSlug: 'gemma', compiledConfigChecksum: null },
  draft: null, assignment: { tenantDefault: false, departmentCount: 0, selectorCount: 0 }, origin: { sourceTenantId: null, sourceSlug: null },
  tags: [], updatedAt: '2026-09-01T10:00:00.000Z',
};

const CAPS = { supportsTools: false, supportsVision: false, supportsAttachments: false, voices: [], supportedGenerationParams: ['temperature', 'maxTokens'] };
const BASE_MODEL = { description: null, providerId: 'hope', provider: 'lm-studio', providerClass: 'engine-served', readiness: 'ready', readinessCheckedAt: null, readinessDetail: null, usable: true, unusableReason: null };
const MODELS = [
  { ...BASE_MODEL, id: 'm-1', slug: 'gemma', name: 'Gemma', taskType: 'TEXT_GENERATION', capabilities: CAPS },
  { ...BASE_MODEL, id: 'm-asr', slug: 'whisper-large-v3', name: 'Whisper Large v3', taskType: 'AUTOMATIC_SPEECH_RECOGNITION', capabilities: { ...CAPS, supportedGenerationParams: [] } },
];
const TEMPLATE = { id: 'tpl-1', name: 'SOAP note', status: 'APPROVED', category: 'SUMMARY', approvedVersionNumber: 3, currentVersionNumber: 3, declaredVariables: [] };
const FRAGMENT_AGENT = agent({
  instruction: {
    fragments: [
      { key: 'intro', promptTemplateId: 'tpl-1', promptVersionNumber: 3 },
      { key: 'outro', promptTemplateId: 'tpl-1', promptVersionNumber: 3 },
    ],
  } as unknown as Agent['instruction'],
});

interface Call { method: string; url: string; body: unknown }
let calls: Call[];
let stored: Agent;

beforeEach(() => {
  calls = [];
  stored = agent();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input), 'http://test.local');
      const method = (init?.method ?? 'GET').toUpperCase();
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, url: url.pathname, body });
      const json = (value: unknown, headers: Record<string, string> = {}, status = 200) => Response.json(value, { headers, status });
      const path = url.pathname;
      if (path === '/api/auth/session') return json({ user: { id: 'u', roles: ['TENANT_ADMIN'] }, effectiveUser: { id: 'u', roles: ['TENANT_ADMIN'] }, effectiveIsElevated: false, isElevated: false });
      if (path.endsWith('ai-models/catalogue')) {
        const taskType = url.searchParams.get('taskType');
        const models = MODELS.filter((model) => !taskType || model.taskType === taskType);
        return json({ providers: [{ id: 'hope', group: 'hope', name: 'Hope provider', providerClass: null, usable: true, reason: null, modelCount: models.length }], models });
      }
      if (path.endsWith('admin/agents/lineages')) return json({ data: [LINEAGE], count: 1, page: 1, limit: 5 });
      if (path.endsWith('admin/agents/a-v2/versions') && method === 'POST') return json({ ...stored, id: 'a-v3', versionNumber: 3, status: 'DRAFT', isActive: false });
      if (path.endsWith('admin/agents/a-v2/versions')) return json([stored]);
      if (path.endsWith('admin/agents/a-v3') && method === 'PATCH') return json({ ...stored, id: 'a-v3', versionNumber: 3, status: 'DRAFT', isActive: false, version: 2 }, { ETag: '"2"' });
      if (path.endsWith('admin/agents/a-v3/publish')) return json({ ...stored, id: 'a-v3', versionNumber: 3, status: 'PUBLISHED', isActive: false });
      if (path.includes('admin/prompt-templates/')) return json(TEMPLATE);
      if (path.endsWith('admin/prompt-templates')) return json({ data: [TEMPLATE] });
      if (path.endsWith('admin/document-templates')) return json([{ id: 'dt', name: 'SOAP layout', slug: 'soap-layout-slug', status: 'APPROVED', pinnedVersionNumber: 2, isDefault: true }]);
      return json([]);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function openEditor(base: Agent) {
  stored = base;
  renderWithProviders(<AgentWizard open onOpenChange={() => undefined} onCreated={() => undefined} edit={{ slug: 'clinic-summary', versionNumber: 2 }} />);
  await screen.findByRole('list', { name: 'Steps' });
  await screen.findByLabelText('Model');
  return screen.getByRole('dialog');
}

describe('AgentWizard — document template (TASK-1157 AC-21, AC-22)', () => {
  it('AC-21: the Review step shows the document template by NAME, not its slug', async () => {
    const wizard = await openEditor(agent({ instruction: { promptTemplateId: 'tpl-1', promptVersionNumber: 3, documentTemplate: { slug: 'soap-layout-slug' } } }));
    fireEvent.click(within(wizard).getByRole('button', { name: 'Next' })); // -> Settings
    fireEvent.click(await within(wizard).findByRole('button', { name: 'Next' })); // -> Review
    const row = (await within(wizard).findByText('Document template')).nextElementSibling;
    await waitFor(() => expect(row?.textContent).toBe('SOAP layout'));
    expect(wizard.textContent).not.toContain('soap-layout-slug');
  });

  it('AC-22: after a template is chosen, a confirmed task switch and a switch back show no template', async () => {
    renderWithProviders(<AgentWizard open onOpenChange={() => undefined} onCreated={() => undefined} />);
    const wizard = await screen.findByRole('dialog', { name: 'New agent' });
    fireEvent.change(wizard.querySelector('#agent-name') as HTMLInputElement, { target: { value: 'Summariser' } });
    fireEvent.click(within(wizard).getByRole('button', { name: 'Next' })); // -> Model & prompt
    fireEvent.click(await screen.findByLabelText('Model'));
    fireEvent.click(await screen.findByRole('option', { name: /Gemma/ }));
    fireEvent.click(within(wizard).getByLabelText('Inline system prompt'));
    setTemplateEditorValue(await within(wizard).findByRole('textbox', { name: 'System prompt' }), 'Summarise.');
    fireEvent.click(within(wizard).getByRole('button', { name: 'Next' })); // -> Settings
    fireEvent.click(await within(wizard).findByLabelText('Document template'));
    fireEvent.click(await screen.findByRole('option', { name: 'SOAP layout' }));
    fireEvent.click(within(wizard).getByRole('button', { name: 'Next' })); // -> Review
    expect((await within(wizard).findByText('Document template')).nextElementSibling?.textContent).toBe('SOAP layout');

    fireEvent.click(within(wizard).getByRole('button', { name: 'Back' })); // -> Settings
    fireEvent.click(within(wizard).getByRole('button', { name: 'Back' })); // -> Model & prompt
    fireEvent.click(within(wizard).getByRole('button', { name: 'Back' })); // -> Basics
    fireEvent.click(within(wizard).getByLabelText('Speech-to-text'));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Switch and clear' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    fireEvent.click(within(wizard).getByLabelText('Text generation'));
    if (screen.queryByRole('alertdialog')) fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Switch and clear' }));

    fireEvent.click(within(wizard).getByRole('button', { name: 'Next' })); // -> Model & prompt
    fireEvent.click(await screen.findByLabelText('Model'));
    fireEvent.click(await screen.findByRole('option', { name: /Gemma/ }));
    fireEvent.click(within(wizard).getByLabelText('Inline system prompt'));
    setTemplateEditorValue(await within(wizard).findByRole('textbox', { name: 'System prompt' }), 'Summarise.');
    fireEvent.click(within(wizard).getByRole('button', { name: 'Next' })); // -> Settings
    const trigger = await within(wizard).findByLabelText('Document template');
    expect(trigger.textContent).toContain('None — platform layout');
    fireEvent.click(within(wizard).getByRole('button', { name: 'Next' })); // -> Review
    expect((await within(wizard).findByText('Document template')).nextElementSibling?.textContent).toBe('None — platform layout');
  });
});

describe('AgentWizard edit — replacing stored fragments (TASK-1157 AC-4)', () => {
  async function chooseInlinePrompt(wizard: HTMLElement) {
    fireEvent.click(within(wizard).getByLabelText('Inline system prompt'));
    setTemplateEditorValue(await within(wizard).findByRole('textbox', { name: 'System prompt' }), 'Summarise the consultation.');
  }
  const writes = () => calls.filter((call) => call.method !== 'GET');

  it('asks "Replace 2 fragments?" before any write, and Replace fragments proceeds (publish)', async () => {
    const wizard = await openEditor(FRAGMENT_AGENT);
    await chooseInlinePrompt(wizard);
    fireEvent.click(within(wizard).getByRole('button', { name: 'Next' })); // -> Settings
    fireEvent.click(await within(wizard).findByRole('button', { name: 'Next' })); // -> Review
    fireEvent.click(await within(wizard).findByRole('button', { name: 'Publish new version' }));

    const ask = await screen.findByRole('alertdialog');
    expect(ask.textContent).toContain('Replace 2 fragments?');
    expect(writes()).toEqual([]);

    fireEvent.click(within(ask).getByRole('button', { name: 'Replace fragments' }));
    await waitFor(() => expect(calls.some((call) => call.url.endsWith('admin/agents/a-v3/publish'))).toBe(true));
    const patch = calls.find((call) => call.method === 'PATCH');
    expect((patch?.body as { instruction: unknown }).instruction).toEqual({ systemPrompt: 'Summarise the consultation.' });
  });

  it('Cancel sends nothing', async () => {
    const wizard = await openEditor(FRAGMENT_AGENT);
    await chooseInlinePrompt(wizard);
    fireEvent.click(within(wizard).getByRole('button', { name: 'Next' }));
    fireEvent.click(await within(wizard).findByRole('button', { name: 'Next' }));
    fireEvent.click(await within(wizard).findByRole('button', { name: 'Publish new version' }));
    const ask = await screen.findByRole('alertdialog');
    fireEvent.click(within(ask).getByRole('button', { name: /cancel|keep/i }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(writes()).toEqual([]);
  });
});
