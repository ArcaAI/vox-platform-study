/**
 * TASK-1080 C1 #1 — the body a published-agent test sends, built from the agent's OWN contract.
 *
 * The Test tab used to post `{ text }` whatever the agent declared: `text` is the deprecated alias
 * of `message` (TASK-1036 OD-8), and an agent whose prompt binds placeholders was refused with
 * `PROMPT_VARIABLE_UNRESOLVED` because nothing could be typed for them. Two published facts say
 * what a call must carry, and nothing here guesses beyond them:
 *
 *  - `inputSchema.properties` — whether the user turn is `message` or (only on a schema frozen
 *    before `message` existed) `text`. No schema ⇒ the task default, which takes `message`.
 *  - `compiledConfig.requiredVariables` — stamped at publish (`agent-required-variables.ts`), each
 *    path routed to the request key that satisfies it: a bare name (or `variables.x`) is a prompt
 *    value, `trigger.*` / `context.*` is the run context (the two roots are one on this plane),
 *    and `input.*` is a top-level body field.
 *
 * A NER agent reads `text` (the runtime's `invokeNer`), never `message`.
 *
 * `trigger` is the request's `context`, so a `trigger.context.<name>` binding reads
 * `context.context.<name>`, a `{{context.<name>}}` placeholder reads `context.<name>` and a bare
 * `{{<name>}}` a `variables` entry. The form asks once, for the path the prompt names; the body
 * repeats that value under the other two spellings (see {@link buildInvocationBody}).
 */
import type { AgentTask } from '../api/types';

export interface InvocationPlan {
  /** The body key of the user turn, or `null` when the schema declares no text field at all. */
  textField: 'message' | 'text' | null;
  /** Bare prompt values (`variables.<name>`). */
  variableNames: string[];
  /** Dotted paths UNDER the request's `context` object (root stripped). */
  contextPaths: string[];
  /** TASK-1094 M9 — each context path's label: the path exactly as the prompt names it (`trigger.context.x`). */
  contextLabels: Record<string, string>;
  /** Top-level body fields an `input.*` placeholder reads. */
  inputFields: string[];
  /** Context paths read as `trigger.context.<name>`, keyed by path, valued by the bare `<name>` the same value is also sent under. */
  aliases: Record<string, string>;
  /** False when the agent is bound to a context schema: it may refuse a top-level context key it never declared. */
  mirrorIntoContext: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requiredVariablesOf(compiledConfig: Record<string, unknown> | null | undefined): string[] {
  const declared = compiledConfig?.requiredVariables;
  return Array.isArray(declared) ? declared.filter((name): name is string => typeof name === 'string' && name.length > 0) : [];
}

function pushUnique(list: string[], value: string): void {
  if (value && !list.includes(value)) list.push(value);
}

/**
 * TASK-1094 M9 — `requiredVariables` on the admin response wins: the gateway recomputes it for a row
 * whose artifact predates the publish-time stamp (every seeded agent), where the raw
 * `compiledConfig.requiredVariables` is absent and the tab used to render no field at all.
 */
export function planInvocation(agent: {
  task: AgentTask;
  inputSchema: Record<string, unknown> | null;
  compiledConfig: Record<string, unknown> | null;
  requiredVariables?: readonly string[] | null;
  contextSchemaId?: string | null;
}): InvocationPlan {
  const plan: InvocationPlan = {
    textField: 'message',
    variableNames: [],
    contextPaths: [],
    contextLabels: {},
    inputFields: [],
    aliases: {},
    mirrorIntoContext: !agent.contextSchemaId && !isRecord(agent.compiledConfig?.contextSchema),
  };
  if (agent.task === 'NAMED_ENTITY_RECOGNITION') {
    plan.textField = 'text';
  } else {
    const properties = isRecord(agent.inputSchema?.properties) ? agent.inputSchema.properties : null;
    if (properties) plan.textField = 'message' in properties ? 'message' : 'text' in properties ? 'text' : null;
  }

  const required = Array.isArray(agent.requiredVariables)
    ? agent.requiredVariables.filter((name) => typeof name === 'string' && name.length > 0)
    : requiredVariablesOf(agent.compiledConfig);
  for (const path of required) {
    const [root, ...rest] = path.split('.');
    if (rest.length === 0) pushUnique(plan.variableNames, root);
    else if (root === 'variables') pushUnique(plan.variableNames, rest.join('.'));
    else if (root === 'trigger' || root === 'context') {
      const under = rest.join('.');
      pushUnique(plan.contextPaths, under);
      plan.contextLabels[under] ??= path;
      const [, scope, name, ...deeper] = path.split('.');
      if (root === 'trigger' && scope === 'context' && name && deeper.length === 0) plan.aliases[under] = name;
    }
    else if (root === 'input') pushUnique(plan.inputFields, rest.join('.'));
    // A dotted path on a root the agent BINDS is still a caller prompt value under that root's name.
    else pushUnique(plan.variableNames, root);
  }
  return plan;
}

export interface InvocationValues {
  /** The user turn (message / text). */
  text: string;
  /** One entry per plan field, keyed by {@link valueKey} (so a variable and an input field may share a name). */
  values: Record<string, string>;
  /** The optional advanced context JSON; per-path values are written over it. */
  context: Record<string, unknown> | null;
}

/** The key a plan field's typed value is stored under in {@link InvocationValues.values}. */
export function valueKey(kind: 'variable' | 'context' | 'input', name: string): string {
  return `${kind}:${name}`;
}

function setPath(target: Record<string, unknown>, path: string, value: unknown): void {
  const segments = path.split('.');
  let cursor = target;
  for (const segment of segments.slice(0, -1)) {
    if (!isRecord(cursor[segment])) cursor[segment] = {};
    cursor = cursor[segment] as Record<string, unknown>;
  }
  cursor[segments[segments.length - 1]] = value;
}

function clone(value: Record<string, unknown>): Record<string, unknown> {
  return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
}

/**
 * The invocation body. Blank values are omitted so the gateway names what is still missing.
 * A `trigger.context.<name>` value is also sent as the `{{context.<name>}}` read and the bare
 * `{{<name>}}` variable, without overwriting anything the user supplied for those slots.
 */
export function buildInvocationBody(plan: InvocationPlan, input: InvocationValues): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (plan.textField && input.text.trim().length > 0) body[plan.textField] = input.text;

  const variables: Record<string, string> = {};
  for (const name of plan.variableNames) {
    const value = input.values[valueKey('variable', name)];
    if (value?.trim()) variables[name] = value;
  }

  for (const field of plan.inputFields) {
    const value = input.values[valueKey('input', field)];
    if (value?.trim()) setPath(body, field, value);
  }

  const context = input.context ? clone(input.context) : {};
  for (const path of plan.contextPaths) {
    const value = input.values[valueKey('context', path)];
    if (value?.trim()) setPath(context, path, value);
  }
  for (const [path, name] of Object.entries(plan.aliases)) {
    const value = input.values[valueKey('context', path)];
    if (!value?.trim()) continue;
    if (!(name in variables)) variables[name] = value;
    if (plan.mirrorIntoContext && !(name in context)) context[name] = value;
  }
  if (Object.keys(variables).length) body.variables = variables;
  if (Object.keys(context).length) body.context = context;
  return body;
}

function hasValue(root: Record<string, unknown> | null, path: string): boolean {
  let cursor: unknown = root;
  for (const segment of path.split('.')) {
    if (!isRecord(cursor)) return false;
    cursor = cursor[segment];
  }
  return cursor !== undefined && cursor !== null && String(cursor).trim().length > 0;
}

/**
 * The required values the form left empty, named the way the prompt reads them (the gateway's own
 * `missingVariables` spelling), for a run that failed without saying which. A value the advanced
 * context JSON already carries is not empty.
 */
export function blankPromptValues(plan: InvocationPlan, input: Pick<InvocationValues, 'values' | 'context'>): string[] {
  const blank: string[] = [];
  for (const name of plan.variableNames) {
    if (!input.values[valueKey('variable', name)]?.trim()) blank.push(`variables.${name}`);
  }
  for (const path of plan.contextPaths) {
    if (!input.values[valueKey('context', path)]?.trim() && !hasValue(input.context, path)) blank.push(plan.contextLabels[path] ?? `context.${path}`);
  }
  for (const field of plan.inputFields) {
    if (!input.values[valueKey('input', field)]?.trim()) blank.push(`input.${field}`);
  }
  return blank;
}
