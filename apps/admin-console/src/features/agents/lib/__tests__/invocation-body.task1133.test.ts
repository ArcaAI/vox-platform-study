/**
 * TASK-1133 (F-18) — the Studio form for a template-bound agent with a `| default()` placeholder.
 *
 * A `trigger.context.<name>` binding and a `{{context.<name>}}` read are two slots of the same
 * call (`trigger` is the request's context, so the binding reads `context.context.<name>` and the
 * read `context.<name>`; a bare `{{<name>}}` is a `variables` entry). The form asks once, for the
 * path the prompt names, and the body carries every spelling the gateway can read — except a
 * top-level context key on an agent whose context schema may refuse unknown keys.
 */
import { describe, expect, it } from 'vitest';
import { blankPromptValues, buildInvocationBody, planInvocation, valueKey } from '../invocation-body';

const REQUIRED = ['trigger.context.pre_summary_text', 'context.safe_age'];

function planOf(overrides: { contextSchemaId?: string | null; requiredVariables?: string[] } = {}) {
  return planInvocation({ task: 'TEXT_GENERATION', inputSchema: null, compiledConfig: null, requiredVariables: REQUIRED, ...overrides });
}

describe('buildInvocationBody — one typed value, every slot the gateway reads (F-18, OD-2)', () => {
  it('copies a trigger.context.<name> value into the context read and the variables entry', () => {
    const body = buildInvocationBody(planOf(), {
      text: 'Summarise',
      values: { [valueKey('context', 'context.pre_summary_text')]: 'prior notes' },
      context: null,
    });
    expect(body).toEqual({
      message: 'Summarise',
      variables: { pre_summary_text: 'prior notes' },
      context: { context: { pre_summary_text: 'prior notes' }, pre_summary_text: 'prior notes' },
    });
  });

  it('never invents a top-level context key for an agent bound to a context schema', () => {
    const body = buildInvocationBody(planOf({ contextSchemaId: 'ctx-1' }), {
      text: '',
      values: { [valueKey('context', 'context.pre_summary_text')]: 'prior notes' },
      context: null,
    });
    expect(body).toEqual({ variables: { pre_summary_text: 'prior notes' }, context: { context: { pre_summary_text: 'prior notes' } } });
  });

  it('a plain context.<name> path is sent once, where the prompt reads it', () => {
    const body = buildInvocationBody(planOf(), { text: '', values: { [valueKey('context', 'safe_age')]: '54' }, context: null });
    expect(body).toEqual({ context: { safe_age: '54' } });
  });

  it('does not overwrite a value the user supplied in the advanced context or as a prompt value', () => {
    const plan = planInvocation({ task: 'TEXT_GENERATION', inputSchema: null, compiledConfig: null, requiredVariables: ['trigger.context.pre_summary_text', 'pre_summary_text'] });
    const body = buildInvocationBody(plan, {
      text: '',
      values: { [valueKey('context', 'context.pre_summary_text')]: 'from the form', [valueKey('variable', 'pre_summary_text')]: 'typed variable' },
      context: { pre_summary_text: 'from the json' },
    });
    expect(body.variables).toEqual({ pre_summary_text: 'typed variable' });
    expect((body.context as Record<string, unknown>).pre_summary_text).toBe('from the json');
  });

  it('a blank value adds nothing', () => {
    expect(buildInvocationBody(planOf(), { text: 'Summarise', values: { [valueKey('context', 'context.pre_summary_text')]: '  ' }, context: null })).toEqual({ message: 'Summarise' });
  });
});

describe('blankPromptValues — which required values the form left empty (F-18, AC-5)', () => {
  it('names each empty value by the path the prompt reads', () => {
    const plan = planInvocation({ task: 'TEXT_GENERATION', inputSchema: null, compiledConfig: null, requiredVariables: ['tone', 'variables.language', 'trigger.context.pre_summary_text', 'context.safe_age', 'input.notes'] });
    expect(blankPromptValues(plan, { values: {}, context: null })).toEqual(['variables.tone', 'variables.language', 'trigger.context.pre_summary_text', 'context.safe_age', 'input.notes']);
  });

  it('skips a value that is typed, and one the advanced context already carries', () => {
    const plan = planOf();
    expect(
      blankPromptValues(plan, { values: { [valueKey('context', 'context.pre_summary_text')]: 'x' }, context: { safe_age: 54 } }),
    ).toEqual([]);
  });

  it('treats whitespace as empty', () => {
    expect(blankPromptValues(planOf(), { values: { [valueKey('context', 'safe_age')]: ' ', [valueKey('context', 'context.pre_summary_text')]: 'x' }, context: null })).toEqual(['context.safe_age']);
  });
});
