/**
 * TASK-1094 minors — the publish success step keeps the confirm step's frame so "Done" lands where
 * "Publish" was (no footer shift under the cursor), a number parameter outside its range shows an
 * inline error, and an emptied inline system prompt says it is required.
 */
import { cleanup, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '@/test/render';
import type { Agent } from '../../api/types';
import { AgentPublishDialog } from '../agent-publish-dialog';
import { ParametersForm } from '../parameters-form';
import { InstructionBindingForm } from '../instruction-binding-form';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function agent(overrides: Partial<Agent> = {}): Agent {
  return {
    id: 'a-1',
    tenantId: 't',
    slug: 'clinic',
    name: 'Clinic',
    description: null,
    task: 'TEXT_GENERATION',
    versionNumber: 1,
    parentVersionId: null,
    sourceAgentId: null,
    sourceTenantId: null,
    sourceSlug: null,
    sourceVersionNumber: null,
    status: 'DRAFT',
    isActive: false,
    modelId: 'm-1',
    contextSchemaId: null,
    contextSchemaVersionNumber: null,
    modelSlug: 'gemma',
    fallbacks: [],
    instruction: null,
    parameters: {},
    inputSchema: null,
    outputSchema: null,
    tools: null,
    compiledConfig: null,
    compiledConfigChecksum: null,
    validationReport: null,
    validatedAt: null,
    publishedAt: null,
    deprecatedAt: null,
    resourceStatus: 'ENABLED',
    tags: [],
    createdAt: '2026-09-01T10:00:00.000Z',
    updatedAt: '2026-09-01T10:00:00.000Z',
    createdBy: null,
    updatedBy: null,
    version: 1,
    ...overrides,
  };
}

const frame = () => (document.querySelector('[data-slot="dialog-content"]') as HTMLElement).className;

describe('AgentPublishDialog — no footer shift on success', () => {
  it('renders the confirm and the published steps in the same fixed frame', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json([])),
    );
    const { rerender } = renderWithProviders(<AgentPublishDialog open onOpenChange={vi.fn()} onConfirm={vi.fn()} agent={agent()} published={null} />);
    const confirmFrame = frame();
    rerender(
      <AgentPublishDialog
        open
        onOpenChange={vi.fn()}
        onConfirm={vi.fn()}
        agent={agent()}
        published={agent({ status: 'PUBLISHED', isActive: true })}
      />,
    );
    expect(frame()).toBe(confirmFrame);
    expect(confirmFrame).toContain('h-[70vh]');
  });
});

describe('AgentParametersForm — number range', () => {
  it('shows an inline error for a temperature above the schema maximum', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json([])),
    );
    renderWithProviders(<ParametersForm task="TEXT_GENERATION" value={{ generation: { temperature: 9 } }} onChange={vi.fn()} />);
    expect(screen.getByText(/Enter a value between 0 and 2\./)).toBeTruthy();
  });
});

describe('InstructionBindingForm — empty system prompt', () => {
  it('says the system prompt is required once it is emptied', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json([])),
    );
    const base = {
      mode: 'inline',
      promptTemplateId: null,
      promptVersionNumber: null,
      fragments: [],
      variables: {},
      contextSchemaId: null,
      contextSchemaVersionNumber: null,
    };
    const { rerender } = renderWithProviders(
      <InstructionBindingForm value={{ ...base, systemPrompt: 'You are a scribe.' } as never} onChange={vi.fn()} hideContextSchema />,
    );
    expect(screen.queryByText('Enter a system prompt.')).toBeNull();
    rerender(<InstructionBindingForm value={{ ...base, systemPrompt: '  ' } as never} onChange={vi.fn()} hideContextSchema />);
    expect(await screen.findByText('Enter a system prompt.')).toBeTruthy();
  });

  it('TASK-1157 AC-18 stays quiet on a fresh inline prompt reached from the template mode', () => {
    const base = {
      promptTemplateId: null,
      promptVersionNumber: null,
      systemPrompt: '',
      fragments: [],
      variables: {},
      contextSchemaId: null,
      contextSchemaVersionNumber: null,
    };
    const { rerender } = renderWithProviders(<InstructionBindingForm value={{ ...base, mode: 'template' } as never} onChange={vi.fn()} hideContextSchema />);
    rerender(<InstructionBindingForm value={{ ...base, mode: 'inline' } as never} onChange={vi.fn()} hideContextSchema />);
    expect(screen.queryByText('Enter a system prompt.')).toBeNull();
  });
});
