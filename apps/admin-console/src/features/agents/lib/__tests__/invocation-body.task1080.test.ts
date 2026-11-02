/** TASK-1080 C1 #1 — the published-agent test body comes from the agent's own contract, never a bare `{ text }`. */
import { describe, expect, it } from 'vitest';
import { buildInvocationBody, planInvocation, valueKey } from '../invocation-body';

describe('planInvocation', () => {
  it('sends `message` for a TEXT agent with the default (absent) input schema', () => {
    const plan = planInvocation({ task: 'TEXT_GENERATION', inputSchema: null, compiledConfig: null });
    expect(plan.textField).toBe('message');
    expect(plan.variableNames).toEqual([]);
    expect(plan.contextPaths).toEqual([]);
  });

  it('keeps `text` only when the frozen schema declares `text` and not `message`', () => {
    const legacy = planInvocation({ task: 'TEXT_GENERATION', inputSchema: { type: 'object', properties: { text: { type: 'string' } } }, compiledConfig: null });
    expect(legacy.textField).toBe('text');
    const both = planInvocation({ task: 'TEXT_GENERATION', inputSchema: { properties: { text: {}, message: {} } }, compiledConfig: null });
    expect(both.textField).toBe('message');
  });

  it('has no text field when the schema declares neither', () => {
    const plan = planInvocation({ task: 'TEXT_GENERATION', inputSchema: { properties: { variables: { type: 'object' } } }, compiledConfig: null });
    expect(plan.textField).toBeNull();
  });

  it('NER always reads `text`', () => {
    expect(planInvocation({ task: 'NAMED_ENTITY_RECOGNITION', inputSchema: null, compiledConfig: null }).textField).toBe('text');
  });

  it('splits requiredVariables into prompt values, context paths and input fields', () => {
    const plan = planInvocation({
      task: 'TEXT_GENERATION',
      inputSchema: null,
      compiledConfig: { requiredVariables: ['tone', 'variables.style', 'trigger.context.language', 'context.intake.age', 'input.patientName', '', 42] },
    });
    expect(plan.variableNames).toEqual(['tone', 'style']);
    expect(plan.contextPaths).toEqual(['context.language', 'intake.age']);
    expect(plan.inputFields).toEqual(['patientName']);
  });
});

describe('buildInvocationBody', () => {
  const plan = planInvocation({
    task: 'TEXT_GENERATION',
    inputSchema: null,
    compiledConfig: { requiredVariables: ['tone', 'trigger.context.language', 'input.patientName'] },
  });

  it('builds message + variables + nested context + input fields, omitting blanks', () => {
    const body = buildInvocationBody(plan, {
      text: 'Summarise this',
      values: { [valueKey('variable', 'tone')]: 'warm', [valueKey('context', 'context.language')]: 'en', [valueKey('input', 'patientName')]: '' },
      context: null,
    });
    // TASK-1133: a trigger.context.<name> value is also sent as the `{{context.<name>}}` read and the bare variable.
    expect(body).toEqual({ message: 'Summarise this', variables: { tone: 'warm', language: 'en' }, context: { context: { language: 'en' }, language: 'en' } });
  });

  it('merges the advanced context JSON under the per-path values (path values win)', () => {
    const body = buildInvocationBody(plan, { text: '', values: { [valueKey('context', 'context.language')]: 'ml' }, context: { context: { language: 'en', region: 'kl' }, intake: { age: 3 } } });
    expect(body).toEqual({ variables: { language: 'ml' }, context: { context: { language: 'ml', region: 'kl' }, intake: { age: 3 }, language: 'ml' } });
  });

  it('never sends the deprecated `text` alias for a current TEXT agent', () => {
    expect(buildInvocationBody(plan, { text: 'hi', values: {}, context: null })).not.toHaveProperty('text');
  });
});
