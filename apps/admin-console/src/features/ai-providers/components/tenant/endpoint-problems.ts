/**
 * TASK-1166 W5-C1-T — what went wrong adding or testing an endpoint, in plain words (board
 * `AIProviders-Tenant-Errors`). The gateway answers in three shapes and this is the one place they
 * are read:
 *   - a probe RESULT with `ok: false` and a message (`Rejected — invalid key`, `Could not reach endpoint: …`,
 *     a redirect, which the probe never follows);
 *   - a 400 from the egress guard (`must use https`, `restricted range`, `could not be resolved`), whose
 *     message names the host and never the URL;
 *   - a structured refusal with a `code` (`CONNECTION_CLOUD_VENDOR_HOST`, `TENANT_SELF_HOSTED_INFERENCE_DISABLED`).
 */

import { gatewayErrorCode, type TestProviderConnectionResult } from '../../api/types';
import type { CloudVendorId } from '../../model/provider-catalogue';

export type EndpointProblemKey =
  | 'http'
  | 'private'
  | 'vendor-host'
  | 'unreachable'
  | 'key-rejected'
  | 'redirect'
  | 'no-model-list'
  | 'self-hosted-disabled'
  | 'other';

export interface EndpointProblem {
  key: EndpointProblemKey;
  /** A short status word for the badge beside the title. */
  badge: string;
  title: string;
  body: string;
  /** "How to fix it" / "Check these". */
  fixesTitle: string;
  fixes: string[];
  /** The host the problem is about, when the gateway named one. */
  host?: string;
}

const HTTP: Omit<EndpointProblem, 'host'> = {
  key: 'http',
  badge: 'Not allowed',
  title: 'Address starts with http://',
  body: 'Use an address that starts with https://. With http://, patient data would cross the internet unencrypted.',
  fixesTitle: 'How to fix it',
  fixes: [
    'Change the start of the address to https://.',
    'No certificate on the server yet? Ask your IT team to add one.',
    'If HOPE support has allowed this exact address for your hospital, it is accepted as typed.',
  ],
};

export function httpProblem(): EndpointProblem {
  return { ...HTTP };
}

function privateProblem(host: string | undefined): EndpointProblem {
  return {
    key: 'private',
    badge: 'Not allowed',
    title: 'Address points to a private network',
    body: host
      ? `HOPE can’t reach private addresses. ${host} leads to an address inside a private network.`
      : 'HOPE can’t reach private addresses, and this one leads inside a private network.',
    fixesTitle: 'How to fix it',
    fixes: [
      'Publish the server at a public https:// address, for example through your hospital’s API gateway.',
      'Or ask HOPE support to allow this address for your hospital. Only HOPE can allow private addresses.',
    ],
    host,
  };
}

function unreachableProblem(host: string | undefined, detail?: string): EndpointProblem {
  return {
    key: 'unreachable',
    badge: 'Unreachable',
    title: 'Couldn’t reach the server',
    body: `HOPE tried ${host ?? 'the address'} and got no usable answer.${detail ? ` ${detail}` : ''}`,
    fixesTitle: 'Check these',
    fixes: [
      'The server is switched on and its API is running.',
      'Your firewall lets HOPE connect. HOPE support can tell you which addresses to allow.',
      'The address is right, including the /v1 at the end.',
    ],
    host,
  };
}

const KEY_REJECTED: EndpointProblem = {
  key: 'key-rejected',
  badge: '401',
  title: 'The server rejected the API key',
  body: 'The key wasn’t accepted. The server said the key is wrong or has expired.',
  fixesTitle: 'How to fix it',
  fixes: ['Copy the key again from your server’s settings and paste it here.', 'If the server needs no key, choose None under Authentication.'],
};

function redirectProblem(host: string | undefined): EndpointProblem {
  return {
    key: 'redirect',
    badge: 'Redirect',
    title: 'The server sent HOPE to a different address',
    body: `${host ?? 'The address'} answered with a redirect. HOPE never follows redirects, so patient data only goes to the address you entered.`,
    fixesTitle: 'How to fix it',
    fixes: [
      'Enter the final address of the API instead.',
      'A redirect to a sign-in page usually means the server sits behind single sign-on. Ask IT for an API address that accepts a key.',
    ],
    host,
  };
}

export const NO_MODEL_LIST: EndpointProblem = {
  key: 'no-model-list',
  badge: 'Connected',
  title: 'Connected, but no model list',
  body: 'Your server doesn’t answer /v1/models, so HOPE can’t list its models. You can still save: type each model id exactly as your server expects it.',
  fixesTitle: 'What to do',
  fixes: ['Add each model id below.'],
};

const SELF_HOSTED_DISABLED: EndpointProblem = {
  key: 'self-hosted-disabled',
  badge: 'Not allowed',
  title: 'Self-hosted endpoints are turned off for your hospital',
  body: 'HOPE has turned off self-hosted endpoints for your hospital, so this one can’t be saved.',
  fixesTitle: 'What to do',
  fixes: ['Contact HOPE support to turn them on, or add your own cloud account instead.'],
};

function vendorHostProblem(host: string | undefined): EndpointProblem {
  return {
    key: 'vendor-host',
    badge: 'Cloud vendor',
    title: `This address belongs to ${host ? vendorLabelOfHost(host) : 'a cloud vendor'}`,
    body: 'Saved as a self-hosted endpoint, it would receive raw patient data with no pseudonymization.',
    fixesTitle: 'Recommended',
    fixes: ['Add it as your own cloud account instead. HOPE then sends it pseudonymized text, without names or record numbers.'],
    host,
  };
}

function hostIn(message: string): string | undefined {
  return /Host '([^']+)'/.exec(message)?.[1] ?? /'([a-z0-9.-]+\.[a-z]{2,})'/i.exec(message)?.[1];
}

/** What a probe result means, or `null` when it connected and listed models. */
export function problemOfProbe(result: TestProviderConnectionResult, host: string | undefined): EndpointProblem | null {
  if (result.ok) return result.discoveredModels && result.discoveredModels.length > 0 ? null : NO_MODEL_LIST;
  const message = result.message ?? '';
  if (/redirect/i.test(message)) return redirectProblem(host);
  if (/rejected|invalid (key|subscription)|\b401\b|\b403\b/i.test(message)) return KEY_REJECTED;
  return unreachableProblem(host, message);
}

/** What a gateway refusal (a thrown error) means. */
export function problemOfError(error: unknown, host: string | undefined): EndpointProblem {
  const code = gatewayErrorCode(error);
  const details = (error as { details?: { host?: unknown } } | null)?.details;
  const message = error instanceof Error ? error.message : String(error);
  const named = (typeof details?.host === 'string' ? details.host : undefined) ?? hostIn(message) ?? host;
  if (code === 'CONNECTION_CLOUD_VENDOR_HOST') return vendorHostProblem(named);
  if (code === 'TENANT_SELF_HOSTED_INFERENCE_DISABLED') return SELF_HOSTED_DISABLED;
  if (/must use https|scheme '.*' is not permitted/i.test(message)) return { ...HTTP, host: named };
  if (/restricted range|private|egress allow-list/i.test(message)) return privateProblem(named);
  if (/redirect/i.test(message)) return redirectProblem(named);
  if (/could not be resolved|did not resolve|could not reach|timed? ?out/i.test(message)) return unreachableProblem(named);
  return {
    key: 'other',
    badge: 'Not saved',
    title: 'HOPE couldn’t use this endpoint',
    body: message,
    fixesTitle: 'What to do',
    fixes: ['Check the details above and try again. If it keeps happening, contact HOPE support.'],
    host: named,
  };
}

// ── Cloud vendor hosts ───────────────────────────────────────────────────────

const VENDOR_HOST_RULES: readonly { test: RegExp; vendor: CloudVendorId; label: string }[] = [
  { test: /\.(openai|services\.ai|cognitiveservices)\.azure\.com$/, vendor: 'azure', label: 'Azure OpenAI' },
  { test: /(^|\.)openai\.com$/, vendor: 'openai', label: 'OpenAI' },
  { test: /(^|\.)anthropic\.com$/, vendor: 'anthropic', label: 'Anthropic' },
  { test: /bedrock[a-z0-9-]*\..*amazonaws\.com(\.cn)?$/, vendor: 'bedrock', label: 'AWS Bedrock' },
  { test: /(^|\.)googleapis\.com$/, vendor: 'vertex', label: 'Google Vertex AI' },
];

/** The vendor a host belongs to, for "Add as cloud account". `null` for a vendor HOPE has no account type for. */
export function vendorOfHost(host: string): CloudVendorId | null {
  return VENDOR_HOST_RULES.find((rule) => rule.test.test(host.toLowerCase()))?.vendor ?? null;
}

export function vendorLabelOfHost(host: string): string {
  return VENDOR_HOST_RULES.find((rule) => rule.test.test(host.toLowerCase()))?.label ?? 'a cloud vendor';
}
