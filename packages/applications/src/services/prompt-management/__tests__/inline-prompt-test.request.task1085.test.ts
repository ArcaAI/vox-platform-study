/**
 * TASK-1085 — the `inline` override on the prompt-template test (and finalize) bodies.
 *
 * An unsaved edit travels as `inline: { content, variables }` — the SAME shape and bounds the
 * update DTO accepts for a saved edit (content ≤ 50 000 chars, `variables` an ARRAY of typed
 * declarations), so the test cannot accept a body the save would refuse. Real class-validator, no mocks.
 */
import { describe, expect, it } from 'vitest';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { FinalizePromptTestRequest } from '../dto/finalize-prompt-test.request';
import { TestPromptTemplateRequest } from '../dto/test-prompt-template.request';

async function errorsOf<T extends object>(cls: new () => T, data: Record<string, unknown>): Promise<string[]> {
  const errors = await validate(plainToInstance(cls, data), { whitelist: true, forbidNonWhitelisted: true, forbidUnknownValues: true });
  const flatten = (list: typeof errors): string[] =>
    list.flatMap((error) => [...Object.values(error.constraints ?? {}), ...flatten(error.children ?? [])]);
  return flatten(errors);
}

const declaration = { name: 'topic', type: 'string', required: true };

describe.each([
  ['TestPromptTemplateRequest', TestPromptTemplateRequest],
  ['FinalizePromptTestRequest', FinalizePromptTestRequest],
] as const)('%s.inline (TASK-1085)', (_name, cls) => {
  const base = cls === FinalizePromptTestRequest ? { taskId: 'task-1' } : {};

  it('accepts inline content with typed variable declarations', async () => {
    expect(await errorsOf(cls, { ...base, inline: { content: 'Summarize {{topic}}.', variables: [declaration] } })).toEqual([]);
  });

  it('accepts inline content without declarations', async () => {
    expect(await errorsOf(cls, { ...base, inline: { content: 'Summarize the case.' } })).toEqual([]);
  });

  it('rejects an empty or missing inline content', async () => {
    expect((await errorsOf(cls, { ...base, inline: { content: '' } })).length).toBeGreaterThan(0);
    expect((await errorsOf(cls, { ...base, inline: {} })).length).toBeGreaterThan(0);
  });

  it('rejects inline content above the 50 000-character save bound', async () => {
    expect((await errorsOf(cls, { ...base, inline: { content: 'x'.repeat(50_001) } })).length).toBeGreaterThan(0);
  });

  it('rejects the retired legacy variables MAP and malformed declarations', async () => {
    expect((await errorsOf(cls, { ...base, inline: { content: 'x', variables: { topic: 'string' } } })).length).toBeGreaterThan(0);
    expect((await errorsOf(cls, { ...base, inline: { content: 'x', variables: [{ name: 'topic', type: 'nope', required: true }] } })).length).toBeGreaterThan(0);
  });

  it('rejects an undeclared member inside inline (mass-assignment posture)', async () => {
    expect((await errorsOf(cls, { ...base, inline: { content: 'x', status: 'APPROVED' } })).length).toBeGreaterThan(0);
  });
});
