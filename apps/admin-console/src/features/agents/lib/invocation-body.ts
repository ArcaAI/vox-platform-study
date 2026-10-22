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
}): InvocationPlan {
  const plan: InvocationPlan = { textField: 'message', variableNames: [], contextPaths: [], contextLabels: {}, inputFields: [] };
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

/** The invocation body. Blank values are omitted so the gateway names what is still missing. */
export function buildInvocationBody(plan: InvocationPlan, input: InvocationValues): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (plan.textField && input.text.trim().length > 0) body[plan.textField] = input.text;

  const variables: Record<string, string> = {};
  for (const name of plan.variableNames) {
    const value = input.values[valueKey('variable', name)];
    if (value?.trim()) variables[name] = value;
  }
  if (Object.keys(variables).length) body.variables = variables;

  for (const field of plan.inputFields) {
    const value = input.values[valueKey('input', field)];
    if (value?.trim()) setPath(body, field, value);
  }

  const context = input.context ? clone(input.context) : {};
  for (const path of plan.contextPaths) {
    const value = input.values[valueKey('context', path)];
    if (value?.trim()) setPath(context, path, value);
  }
  if (Object.keys(context).length) body.context = context;
  return body;
}
