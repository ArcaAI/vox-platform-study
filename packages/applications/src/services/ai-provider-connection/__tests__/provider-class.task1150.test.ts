/**
 * TASK-1150 C-1 — `isCloudByoProvider` used to mean two things: "a tenant may hold it" and "it is a
 * cloud vendor". The new provider is the first where those differ, so they are two predicates now.
 */
import { describe, expect, it } from 'vitest';
import {
  CLOUD_BYO_PROVIDERS,
  ENGINE_SERVED_PROVIDERS,
  KNOWN_PROVIDER_IDS,
  PLATFORM_SELF_HOST_PROVIDERS,
  TENANT_SELF_HOST_PROVIDERS,
  isCloudByoProvider,
  isKnownCloudVendorHost,
  isTenantSelfHostProvider,
  mayTenantHold,
  providerClassOf,
} from '../constants';
import { SELF_HOSTED_PROVIDER_IDS } from '../../usageLedger/vocabulary';

const ID = 'openai-compatible';
const SYSTEM = { tenantId: '00000000-0000-0000-0000-000000000000' };
const TENANT = { tenantId: 'tenant-1' };

describe('the vocabulary', () => {
  it.each(['llm', 'stt', 'tts'] as const)('%s lists the provider as tenant self-host', (service) => {
    expect(TENANT_SELF_HOST_PROVIDERS[service]).toContain(ID);
    expect(isTenantSelfHostProvider(service, ID)).toBe(true);
    expect(mayTenantHold(service, ID)).toBe(true);
    expect(isCloudByoProvider(service, ID)).toBe(false);
  });

  it.each(['embeddings', 'rerank', 'vector', 'model-registry'] as const)('%s does not', (service) => {
    expect(isTenantSelfHostProvider(service, ID)).toBe(false);
    expect(mayTenantHold(service, ID)).toBe(false);
  });

  it('is known, but on none of the lists that would mislabel it', () => {
    expect(KNOWN_PROVIDER_IDS.has(ID)).toBe(true);
    expect(Object.values(CLOUD_BYO_PROVIDERS).flat()).not.toContain(ID);
    expect(ENGINE_SERVED_PROVIDERS.has(ID)).toBe(false);
    expect(Object.values(PLATFORM_SELF_HOST_PROVIDERS).flat()).not.toContain(ID);
    expect(SELF_HOSTED_PROVIDER_IDS.has(ID)).toBe(false);
  });

  it('mayTenantHold keeps every cloud answer and refuses a platform engine', () => {
    expect(mayTenantHold('llm', 'azure')).toBe(true);
    expect(mayTenantHold('stt', 'azure-foundry')).toBe(true);
    expect(mayTenantHold('llm', 'lm-studio')).toBe(false);
    expect(mayTenantHold('stt', 'vllm')).toBe(false);
  });
});

describe('providerClassOf', () => {
  it('a tenant row on this provider is tenant-self-host, not cloud-byo', () => {
    expect(providerClassOf('llm', ID, TENANT)).toBe('tenant-self-host');
    expect(providerClassOf('stt', ID, TENANT)).toBe('tenant-self-host');
    expect(providerClassOf('tts', ID, TENANT)).toBe('tenant-self-host');
  });

  it('every other tenant row stays cloud-byo', () => {
    expect(providerClassOf('llm', 'azure', TENANT)).toBe('cloud-byo');
    expect(providerClassOf(null, null, TENANT)).toBe('cloud-byo');
  });

  // TASK-1166 (OD-1) — the platform may hold it on llm/stt/tts now: a server it operates, `engine-served`.
  it('a SYSTEM row naming it is engine-served on llm, stt and tts, and nothing on embeddings', () => {
    expect(providerClassOf('llm', ID, SYSTEM)).toBe('engine-served');
    expect(providerClassOf('stt', ID, SYSTEM)).toBe('engine-served');
    expect(providerClassOf('tts', ID, SYSTEM)).toBe('engine-served');
    expect(providerClassOf('embeddings', ID, SYSTEM)).toBeNull();
  });
});

describe('isKnownCloudVendorHost (Q-1a)', () => {
  it.each([
    'api.openai.com',
    'API.OpenAI.com',
    'api.openai.com.',
    'api.anthropic.com',
    'contoso.openai.azure.com',
    'contoso.services.ai.azure.com',
    'contoso.cognitiveservices.azure.com',
    'bedrock-runtime.us-east-1.amazonaws.com',
    'bedrock.eu-west-1.amazonaws.com',
    'us-central1-aiplatform.googleapis.com',
    'generativelanguage.googleapis.com',
    'api.groq.com',
    'api.together.xyz',
    'openrouter.ai',
    'api.mistral.ai',
    'api.cohere.com',
  ])('refuses %s', (host) => {
    expect(isKnownCloudVendorHost(host)).toBe(true);
  });

  // Vendors publish regional and data-residency hosts, so an exact host match let them be labelled local.
  it.each([
    'eu.api.openai.com',
    'openai.com',
    'eu.api.anthropic.com',
    'anthropic.com',
    'eu.api.groq.com',
    'groq.com',
    'eu.api.together.xyz',
    'together.xyz',
    'codestral.mistral.ai',
    'mistral.ai',
    'eu.api.cohere.com',
    'cohere.com',
    'api.cohere.ai',
    'cohere.ai',
    'bedrock-runtime-fips.us-east-1.amazonaws.com',
    'bedrock-runtime.cn-north-1.amazonaws.com.cn',
    'vpce-0a1.bedrock-runtime.us-east-1.vpce.amazonaws.com',
  ])('refuses the regional or apex form %s', (host) => {
    expect(isKnownCloudVendorHost(host)).toBe(true);
  });

  it.each(['inference.hospital.example.com', 'api.openai.com.evil.example.com', 'notopenai.azure.com', 'bedrock.example.com', 'myopenrouter.ai', 's3.amazonaws.com', 'notopenai.com', 'myanthropic.com', 'notgroq.com', 'mytogether.xyz', 'notmistral.ai', 'mycohere.com', 'openai.com.evil.example.com', 'ec2-203-0-113-9.compute-1.amazonaws.com'])(
    'does not refuse %s',
    (host) => {
      expect(isKnownCloudVendorHost(host)).toBe(false);
    },
  );
});
