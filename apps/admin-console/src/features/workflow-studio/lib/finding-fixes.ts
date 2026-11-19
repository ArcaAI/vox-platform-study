/**
 * TASK-1080 F-13 — "how to fix" for each publish-gate finding code (`WORKFLOW_PUBLISH_FINDING_CODES`
 * in `@arcaai/workflow-contract`, mirrored here: the console never bundles the contract at runtime;
 * `problem-row.task1080.test.tsx` pins this table to the contract's list). Plain language, one
 * action each — the row's own message says what is wrong.
 */
const FIXES: Readonly<Record<string, string>> = {
  NODE_CONFIG_SCHEMA: 'Open the step and correct the highlighted settings.',
  AGENT_REF_MISSING: 'Open the step and pick a published agent (or publish the one it names).',
  CEL_INVALID: 'Open the step and fix the expression — the editor shows where it breaks.',
  BRANCH_HANDLE: 'Connect every branch of this step, or remove the branch it does not need.',
  LOOP_BOUNDS: 'Open the loop and set a maximum number of iterations within the allowed range.',
  OUTPUT_PROTOCOL: 'Check what the step returns matches the output it declares.',
  ACTION_KEY: 'Open the step and choose an action from the list.',
  LOOP_BODY: 'Put at least one step inside the loop, and keep its body connected.',
  PORT_BINDING: 'Re-link the step so each input reads an output of a matching type.',
  NODE_CONTRACT: 'Replace the step with a current one from the palette.',
  GUARD_REQUIRED: 'Add the required guard (condition or review) before this step.',
  OVERRIDE_OUT_OF_RANGE: 'Bring the overridden value back within the allowed range.',
  CONTEXT_SCHEMA_NOT_FOUND: 'Open the Trigger step and pick an existing input shape.',
  CONTEXT_SCHEMA_VERSION_NOT_FOUND: 'Open the Trigger step and pick a published version of the input shape.',
  PROMPT_VARIABLE_UNDECLARED: 'Bind the prompt variable to an input, or remove it from the prompt.',
  PROMPT_TEMPLATE_SYNTAX: 'Open the prompt and fix the template syntax it points to.',
  GUARDRAIL_OPTED_OUT: 'Turn the platform guardrail back on for this step unless the opt-out is intended.',
  BINDING_UNKNOWN_PATH: 'Re-pick the input’s source — the value it reads no longer exists.',
  BINDING_NOT_ANCESTOR: 'Read from a step that runs earlier, or link that step before this one.',
  BINDING_TYPE_MISMATCH: 'Bind the input to a value of the type it expects, or add a conversion step.',
  BINDING_UNKNOWN_INPUT: 'Remove the binding — this step has no input of that name.',
  REQUIRED_INPUT_UNBOUND: 'Bind the required input to an earlier step’s output or a trigger field.',
  INPUT_MULTIPLE_PRODUCERS: 'Keep one producer for the input, or use “first available”.',
  CONSULTATION_SCOPE_UNAVAILABLE: 'Enable the consultation source in Settings, or stop reading consultation data here.',
  AGENT_NOTHING_BOUND: 'Bind at least one of the agent’s inputs.',
  SETTINGS_INVALID: 'Open Settings and correct the highlighted values.',
  SETTINGS_SSE_REQUIRES_API: 'In Settings, enable the API connection alongside streaming.',
  SETTINGS_SOCKET_REQUIRES_API: 'In Settings, enable the API connection alongside the socket.',
  SETTINGS_LIVE_AUDIO_REQUIRES_SOCKET: 'In Settings, enable the socket connection for live audio.',
  SETTINGS_UPLOAD_REQUIRES_API: 'In Settings, enable the API connection for uploads.',
  SETTINGS_LIVE_AUDIO_UNREAD: 'Add a speech-to-text step that reads the live audio, or turn live audio off.',
  // TASK-1182 P-9 — a step's version mode contradicts its version pin.
  AGENT_REF_POLICY_CONFLICT: 'Open the step and either choose the agent version to keep, or set it to follow the active version and clear the pinned number.',
  // Agent-side codes the gateway shares with the workflow report (TASK-890 §3.5).
  MODEL_NOT_READY: 'Make the agent’s model available (Models) or pick another model for the agent.',
};

export function howToFix(code: string | undefined | null): string | null {
  return code ? (FIXES[code] ?? null) : null;
}
