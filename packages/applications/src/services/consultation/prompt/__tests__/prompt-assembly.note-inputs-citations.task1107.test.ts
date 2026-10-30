/**
 * TASK-1107 F4 — the note-inputs guidance demands citations only when there is something to cite.
 *
 * "Cite every statement with the labels of the lines it comes from" was sent with every composed
 * note plan, including one whose transcript is a legacy unlabelled TRANSCRIPT item (the composer
 * renders it as plain text, no `[S…]` labels). The model then invented labels or dropped them. The
 * label-and-cite sentences now go out only when the plan's blocks rendered at least one labelled
 * line (`[S<n> E<n> …]`, `[R<n>]`, `[A<n>]`); otherwise the variant without them does.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NOTE_INPUTS_GUIDANCE, NOTE_INPUTS_GUIDANCE_UNLABELLED, hasLabelledInputLine } from '../prompt-assembly.service';
import { composeMessages, type ComposeMessagesInput } from '@arcaai/workflow-contract';

vi.mock('@arcaai/workflow-contract', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@arcaai/workflow-contract')>();
  return { ...actual, composeMessages: vi.fn(actual.composeMessages) };
});

const mockPromptResolutionService = { resolve: vi.fn() };
const mockPromptTemplateRepository = { findById: vi.fn() };
const mockDnaWritingStyleRepository = { findById: vi.fn(), findByIdWithDecryptedFields: vi.fn() };
const mockDepartmentRepository = { findById: vi.fn() };

async function getService() {
  const { PromptAssemblyService } = await import('../prompt-assembly.service');
  return new PromptAssemblyService(
    mockPromptResolutionService as never,
    mockPromptTemplateRepository as never,
    mockDnaWritingStyleRepository as never,
    { get: vi.fn(() => 'tenant-1107') } as never,
    undefined,
    undefined,
    mockDepartmentRepository as never,
  );
}

const base = { tenantId: 'tenant-1107', departmentId: 'dept-1', promptType: 'summary' as const, transcript: '', conversationLanguage: 'en' };

function noteInputsGuidance(): string | undefined {
  const calls = vi.mocked(composeMessages).mock.calls;
  const input: ComposeMessagesInput = calls.at(-1)![0];
  return (input.outputContractParts ?? []).find((part) => part.key === 'note-inputs')?.text;
}

const CITE = 'Cite every statement with the labels of the lines it comes from.';

beforeEach(() => {
  vi.mocked(composeMessages).mockClear();
  vi.clearAllMocks();
  mockPromptResolutionService.resolve.mockResolvedValue({ promptId: 'tpl-1', content: 'Body.', resolvedFrom: 'department' });
  mockPromptTemplateRepository.findById.mockResolvedValue({ id: 'tpl-1', metaData: null });
  mockDepartmentRepository.findById.mockResolvedValue({ name: 'Medicine' });
});

describe('TASK-1107 F4 — the cite instruction follows the rendered labels', () => {
  it('a legacy unlabelled transcript gets the guidance WITHOUT the citation demand', async () => {
    const blocks = [
      { key: 'encounter_1', label: 'Encounter 1 transcript (New visit)', content: 'Doctor: any allergies?\nPatient: penicillin, rash.' },
    ];
    await (await getService()).assemble({ ...base, noteInputBlocks: blocks });
    const guidance = noteInputsGuidance();

    expect(guidance).toBe(NOTE_INPUTS_GUIDANCE_UNLABELLED);
    expect(guidance).not.toContain(CITE);
    expect(guidance).not.toContain('[S<n>');
    expect(guidance).not.toContain('each with its label');
    // Everything else the guidance says still reaches the model.
    expect(guidance).toContain('the later encounter wins');
    expect(guidance).toContain('Clinician-edited sections are the clinician’s own wording');
  });

  it('labelled segment lines keep the full guidance with the citation demand', async () => {
    const blocks = [
      {
        key: 'encounter_1',
        label: 'Encounter 1 transcript (New visit)',
        content: '[S1 E1 Doctor 00:01] Any allergies?\n[S2 E1 Patient 00:04] Penicillin, rash.',
      },
    ];
    await (await getService()).assemble({ ...base, noteInputBlocks: blocks });
    const guidance = noteInputsGuidance();

    expect(guidance).toBe(NOTE_INPUTS_GUIDANCE);
    expect(guidance).toContain(CITE);
  });

  it('an unlabelled transcript with a labelled result line still cites (there is a label to cite)', async () => {
    const blocks = [
      { key: 'encounter_1', label: 'Encounter 1 transcript (New visit)', content: 'Doctor: your HbA1c came back.' },
      { key: 'results', label: 'Results', content: '[R1] HbA1c 7.9 % (2026-10-28)' },
    ];
    await (await getService()).assemble({ ...base, noteInputBlocks: blocks });
    expect(noteInputsGuidance()).toBe(NOTE_INPUTS_GUIDANCE);
  });
});

describe('hasLabelledInputLine', () => {
  it.each([
    ['[S12 E1 Doctor 03:10] text', true],
    ['intro\n[A1] uploaded audio text', true],
    ['[R2] Troponin 12 ng/L', true],
    ['Doctor: we discussed [S1 earlier', false],
    ['A plain transcript line.', false],
    ['F1 allergy: penicillin [S12, A1]', false],
  ])('%j → %s', (content, expected) => {
    expect(hasLabelledInputLine([{ content }])).toBe(expected);
  });
});
