'use client';

import { useId, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { IconRefresh } from '@tabler/icons-react';
import { toast } from 'sonner';
import type { ProviderTypeId } from '@arcaai/types';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Card, CardContent, CardHeader, CardTitle } from '@arcaai/ui/components/shadcn/card';
import { Checkbox } from '@arcaai/ui/components/shadcn/checkbox';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { Textarea } from '@arcaai/ui/components/shadcn/textarea';
import { NativeSelect, NativeSelectOption } from '@arcaai/ui/components/shadcn/native-select';
import { RadioGroup, RadioGroupItem } from '@arcaai/ui/components/shadcn/radio-group';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { StatusBadge } from '@arcaai/ui/components/shared/status-badge';
import { PageHeader } from '@/shared/page/page-header';
import { ScreenTemplate } from '@/shared/page/screen-template';
import { useDeclareConnectionModels, usePutProviderConnection, useTestProviderConnection } from '../../api/hooks';
import { DEFAULT_TASK_TYPE_BY_SERVICE, GOVERNANCE_REASON_MAX, GOVERNANCE_REASON_MIN } from '../../api/provider-plane';
import { useAllProviderConnections } from '../../api/provider-plane-hooks';
import {
  TENANT_SELF_HOST_PROVIDER_ID,
  connectionSlugOf,
  gatewayErrorCode,
  isReservedConnectionSlug,
  isValidConnectionSlug,
  type DeclaredConnectionModel,
  type ProviderAuthMode,
  type TestProviderConnectionRequest,
  type TestProviderConnectionResult,
  type UpsertProviderConnectionRequest,
} from '../../api/types';
import {
  CAPABILITY_LABELS,
  CLOUD_VENDOR_COPY,
  CLOUD_VENDOR_IDS,
  PROVIDER_TYPE_COPY,
  SELF_HOSTED_CAPABILITIES,
  SELF_HOSTED_TYPES,
  cloudVendorServices,
  hostOf,
  providerHref,
  requiresContextLength,
  type CloudVendorId,
} from '../../model/provider-catalogue';
import { MAX_DECLARED_MODELS } from '../connection-models-editor';
import { cloudProvidersFor, type ProviderField } from '../provider-meta';
import { ProviderScopeNotice } from '../provider-scope-notice';
import type { ResolvedProviderScope } from '../use-provider-scope';
import { httpProblem, problemOfError, problemOfProbe, vendorOfHost, type EndpointProblem } from './endpoint-problems';
import { ProblemCard } from './problem-card';
import { RawPatientDataNotice } from './tenant-parts';
import { VendorHostDialog } from './vendor-host-dialog';

type Kind = 'self-hosted' | 'cloud';
type Capability = (typeof SELF_HOSTED_CAPABILITIES)[number];

/**
 * The server software a tenant may pick. HOPE vLLM and HOPE llama.cpp are run BY HOPE, so they are
 * built-ins, never a tenant's own server: the tenant chooses among the others, Custom first.
 */
const TENANT_SERVER_TYPES: readonly ProviderTypeId[] = ['custom', ...SELF_HOSTED_TYPES.filter((type) => type !== 'custom' && !type.startsWith('hope-'))];

const CAPABILITY_HINTS: Readonly<Record<Capability, string>> = {
  llm: 'Clinical notes, summaries and medical entities',
  stt: 'Transcribing consultations',
  tts: 'Reading text aloud',
};

/** A name turned into a legal endpoint id, as a suggestion only. */
function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63);
}

function vendorCapabilities(vendor: CloudVendorId): Capability[] {
  const served = cloudVendorServices(vendor);
  return SELF_HOSTED_CAPABILITIES.filter((capability) => served.includes(capability));
}

/** The vendor's fields for the chosen capabilities (one form for every row the endpoint writes). */
function vendorFields(vendor: CloudVendorId, capabilities: readonly Capability[]): { fields: ProviderField[]; keyLabel: string } {
  const fields = new Map<string, ProviderField>();
  let keyLabel = 'API key';
  for (const capability of capabilities) {
    const meta = cloudProvidersFor(capability).find((candidate) => candidate.id === vendor);
    if (!meta) continue;
    if (meta.keyLabel) keyLabel = meta.keyLabel;
    for (const field of meta.fields) if (!fields.has(field.name)) fields.set(field.name, field);
  }
  return { fields: [...fields.values()], keyLabel };
}

interface ModelChoice {
  use: boolean;
  name: string;
  capability: Capability;
  contextLength: string;
  /** Set only to accept the slug a 409 suggested. */
  slug?: string;
}

interface ManualModel {
  key: number;
  wireModelId: string;
  capability: Capability;
  contextLength: string;
  slug?: string;
}

interface Clash {
  suggestedSlug: string;
  otherSlug: string | null;
}

/**
 * TASK-1166 W5-C1-T — Add endpoint (boards `AIProviders-Tenant-Add`, `-AddDiscover`, `-Errors`).
 *
 * Two steps. Connect collects what the endpoint is; Test and choose models probes it (ephemeral,
 * nothing saved), lists its models and saves: ONE row per capability (If-Match "0" on create), then the
 * declared models of each. The writes are independent, so a retry after a refusal re-sends only what
 * is not saved yet — a row written once is never created twice. Every entry survives Back.
 */
export function AddEndpointWizard({ scope }: { scope: ResolvedProviderScope }) {
  const uid = useId();
  const router = useRouter();
  const connections = useAllProviderConnections(scope.tenantId);
  const put = usePutProviderConnection();
  const declare = useDeclareConnectionModels();
  const probe = useTestProviderConnection();

  // ── Step 1 state ──
  const [step, setStep] = useState<1 | 2>(1);
  const [kind, setKind] = useState<Kind>('self-hosted');
  const [serverType, setServerType] = useState<ProviderTypeId>('custom');
  const [vendor, setVendor] = useState<CloudVendorId>('azure');
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [baseUrl, setBaseUrl] = useState('');
  const [authMode, setAuthMode] = useState<ProviderAuthMode>('bearer');
  const [apiKey, setApiKey] = useState('');
  const [fieldValues, setFieldValues] = useState<Record<string, string>>({});
  const [capabilities, setCapabilities] = useState<ReadonlySet<Capability>>(new Set<Capability>(['llm']));
  const [stepOneErrors, setStepOneErrors] = useState<Record<string, string>>({});
  const [stepOneProblem, setStepOneProblem] = useState<EndpointProblem | null>(null);

  // ── Step 2 state ──
  const [probeResult, setProbeResult] = useState<TestProviderConnectionResult | null>(null);
  const [probeProblem, setProbeProblem] = useState<EndpointProblem | null>(null);
  const [testedAt, setTestedAt] = useState<Date | null>(null);
  const [choices, setChoices] = useState<Record<string, ModelChoice>>({});
  const [manual, setManual] = useState<ManualModel[]>([{ key: 0, wireModelId: '', capability: 'llm', contextLength: '' }]);
  const [rawConfirmed, setRawConfirmed] = useState(false);
  const [fixes, setFixes] = useState<string[]>([]);
  const [saveProblem, setSaveProblem] = useState<EndpointProblem | null>(null);
  const [clashes, setClashes] = useState<Record<string, Clash>>({});
  const [savedRows, setSavedRows] = useState<ReadonlySet<Capability>>(new Set());
  const [acknowledgedHost, setAcknowledgedHost] = useState<string | null>(null);
  const [vendorDialog, setVendorDialog] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [reason, setReason] = useState('');

  const ownRows = useMemo(() => connections.rows.filter((row) => row.managedBy !== 'platform'), [connections.rows]);
  const takenSlugs = useMemo(() => new Set(ownRows.map((row) => connectionSlugOf(row))), [ownRows]);
  /** A tenant's FIRST account of a vendor is that vendor's default row, whose id is the vendor id. */
  const vendorIsFirst = !ownRows.some((row) => row.provider === vendor);
  const effectiveSlug = kind === 'cloud' && vendorIsFirst ? vendor : slug.trim();
  const offered: readonly Capability[] = kind === 'cloud' ? vendorCapabilities(vendor) : SELF_HOSTED_CAPABILITIES;
  const chosen = SELF_HOSTED_CAPABILITIES.filter((capability) => capabilities.has(capability) && offered.includes(capability));
  const cloud = vendorFields(vendor, chosen.length > 0 ? chosen : offered);
  const needsContext = kind === 'self-hosted' && requiresContextLength(serverType);
  const typeLabel = kind === 'cloud' ? CLOUD_VENDOR_COPY[vendor].label : PROVIDER_TYPE_COPY[serverType].label;
  const host = kind === 'self-hosted' ? hostOf(baseUrl.trim()) : hostOf(fieldValues.baseUrl?.trim() || null);
  const discovered = probeResult?.ok ? (probeResult.discoveredModels ?? []) : [];
  const listingMissing = probeProblem?.key === 'no-model-list';
  /** A platform admin acting for a tenant must say why (the gateway records it and shows it to the tenant). */
  const needsReason = scope.elevated;
  const reasonOk = reason.trim().length >= GOVERNANCE_REASON_MIN;
  /** Writes have happened: the id and the kind can no longer change. */
  const committed = savedRows.size > 0;

  function changeName(value: string) {
    setName(value);
    if (!slugTouched) setSlug(slugify(value));
  }

  function changeKind(next: Kind) {
    setKind(next);
    setStepOneProblem(null);
    setStepOneErrors({});
    if (next === 'cloud') setCapabilities(new Set([vendorCapabilities(vendor)[0] ?? 'llm']));
  }

  function changeVendor(next: CloudVendorId) {
    setVendor(next);
    const served = vendorCapabilities(next);
    setCapabilities((current) => {
      const kept = [...current].filter((capability) => served.includes(capability));
      return new Set(kept.length > 0 ? kept : [served[0] ?? 'llm']);
    });
  }

  function validateStepOne(): boolean {
    const errors: Record<string, string> = {};
    let problem: EndpointProblem | null = null;
    if (!name.trim()) errors.name = 'Enter a name.';
    if (!(kind === 'cloud' && vendorIsFirst)) {
      const value = slug.trim();
      if (!value) errors.slug = 'Enter an id.';
      else if (!isValidConnectionSlug(value)) errors.slug = 'Use 2–63 lowercase letters, digits or hyphens, starting with a letter or digit.';
      else if (isReservedConnectionSlug(value)) errors.slug = `“${value}” names a provider. Choose an id of your own, such as “ward-gpu”.`;
      else if (takenSlugs.has(value) && !committed) errors.slug = `Your hospital already has an endpoint with the id “${value}”.`;
    }
    if (kind === 'self-hosted') {
      const address = baseUrl.trim();
      if (!address) errors.baseUrl = 'Enter the address of your server.';
      else if (/^http:\/\//i.test(address)) problem = httpProblem();
      else if (!/^https:\/\/[^/\s]+/i.test(address)) errors.baseUrl = 'Enter a full address that starts with https://.';
      if (authMode === 'bearer' && !apiKey.trim() && !committed) errors.apiKey = 'Enter the API key, or choose None.';
    } else if (!apiKey.trim() && !committed) {
      errors.apiKey = `Enter the ${cloud.keyLabel}.`;
    }
    if (chosen.length === 0) errors.capabilities = 'Choose at least one thing your team will use it for.';
    setStepOneErrors(errors);
    setStepOneProblem(problem);
    return Object.keys(errors).length === 0 && problem === null;
  }

  function testBody(): TestProviderConnectionRequest {
    if (kind === 'self-hosted') {
      return {
        provider: TENANT_SELF_HOST_PROVIDER_ID,
        baseUrl: baseUrl.trim(),
        authMode,
        ...(authMode === 'bearer' && apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      };
    }
    const body: TestProviderConnectionRequest = { provider: vendor, ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}) };
    for (const field of cloud.fields) {
      const value = fieldValues[field.name]?.trim();
      if (!value || field.store === 'extra') continue;
      (body as Record<string, string>)[field.name] = value;
    }
    return body;
  }

  function runTest() {
    setProbeResult(null);
    setProbeProblem(null);
    probe.mutate(
      { service: chosen[0] ?? 'llm', slug: effectiveSlug, body: testBody(), tenantId: scope.tenantId },
      {
        onSuccess: (result) => {
          setTestedAt(new Date());
          setProbeResult(result);
          setProbeProblem(problemOfProbe(result, host ?? undefined));
          setChoices((current) => {
            const next = { ...current };
            for (const id of result.discoveredModels ?? []) {
              if (next[id]) continue;
              const reported = result.discoveredCapabilities?.[id]?.contextLength;
              next[id] = { use: false, name: id, capability: chosen[0] ?? 'llm', contextLength: reported ? String(reported) : '' };
            }
            return next;
          });
        },
        onError: (error) => {
          setTestedAt(new Date());
          setProbeProblem(problemOfError(error, host ?? undefined));
        },
      },
    );
  }

  function next() {
    if (!validateStepOne()) return;
    setStep(2);
    runTest();
  }

  // ── Save ──

  interface Entry {
    id: string;
    wireModelId: string;
    name: string;
    capability: Capability;
    contextLength: string;
    slug?: string;
  }

  function selectedEntries(): Entry[] {
    const fromList = Object.entries(choices)
      .filter(([id, choice]) => choice.use && discovered.includes(id))
      .map(([id, choice]) => ({ id, wireModelId: id, name: choice.name.trim() || id, capability: choice.capability, contextLength: choice.contextLength, slug: choice.slug }));
    const typed = listingMissing
      ? manual
          .filter((model) => model.wireModelId.trim())
          .map((model) => ({ id: `manual-${model.key}`, wireModelId: model.wireModelId.trim(), name: model.wireModelId.trim(), capability: model.capability, contextLength: model.contextLength, slug: model.slug }))
      : [];
    return [...fromList, ...typed];
  }

  function generatedSlug(entry: Entry): string {
    return entry.slug ?? `${slugify(effectiveSlug)}-${slugify(entry.wireModelId)}`;
  }

  function rowBody(capability: Capability, ackHost: string | null): Omit<UpsertProviderConnectionRequest, 'expectedVersion'> {
    if (kind === 'self-hosted') {
      return {
        provider: TENANT_SELF_HOST_PROVIDER_ID,
        providerType: serverType,
        name: name.trim(),
        baseUrl: baseUrl.trim(),
        extraJson: { authMode, ...(ackHost ? { acknowledgedCloudVendorHost: ackHost } : {}) },
        ...(authMode === 'bearer' && apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        enabled: true,
        ...(needsReason ? { reason: reason.trim() } : {}),
      };
    }
    const columns: Record<string, string> = {};
    const extras: Record<string, string> = {};
    const meta = cloudProvidersFor(capability).find((candidate) => candidate.id === vendor);
    for (const field of meta?.fields ?? []) {
      const value = fieldValues[field.name]?.trim();
      if (!value) continue;
      if (field.store === 'extra') extras[field.name] = value;
      else columns[field.name] = value;
    }
    return {
      provider: vendor,
      name: name.trim(),
      ...columns,
      ...(Object.keys(extras).length > 0 ? { extraJson: extras } : {}),
      ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      enabled: true,
      ...(needsReason ? { reason: reason.trim() } : {}),
    };
  }

  function saveFixes(entries: Entry[]): string[] {
    const list: string[] = [];
    for (const entry of entries) {
      if (needsContext) {
        const value = Number(entry.contextLength);
        if (!Number.isInteger(value) || value <= 0) list.push(`Enter the context length for ${entry.wireModelId}`);
      }
      if (clashes[entry.id]) list.push(`Choose another name for ${entry.wireModelId}`);
    }
    if (kind === 'self-hosted' && !rawConfirmed) list.push('Confirm this server may receive raw patient data');
    if (needsReason && !reasonOk) list.push(`Write a reason of at least ${GOVERNANCE_REASON_MIN} characters`);
    return list;
  }

  async function save(ackHost: string | null = acknowledgedHost) {
    setSaveProblem(null);
    const entries = selectedEntries();
    const problems = saveFixes(entries);
    setFixes(problems);
    if (problems.length > 0) return;

    setSaving(true);
    try {
      // 1. One row per capability not saved yet.
      const saved = new Set(savedRows);
      for (const capability of chosen) {
        if (saved.has(capability)) continue;
        try {
          await put.mutateAsync({ service: capability, slug: effectiveSlug, body: rowBody(capability, ackHost), etag: null, tenantId: scope.tenantId });
          saved.add(capability);
          setSavedRows(new Set(saved));
        } catch (error) {
          const problem = problemOfError(error, host ?? undefined);
          if (problem.key === 'vendor-host' && !ackHost) {
            setVendorDialog(problem.host ?? host ?? '');
            return;
          }
          setSaveProblem(problem);
          return;
        }
      }

      // 2. The declared models, per capability (a replacement list).
      for (const capability of chosen) {
        const mine = entries.filter((entry) => entry.capability === capability);
        if (mine.length === 0) continue;
        const models: DeclaredConnectionModel[] = mine.map((entry) => ({
          wireModelId: entry.wireModelId,
          name: entry.name,
          taskType: DEFAULT_TASK_TYPE_BY_SERVICE[capability] ?? 'TEXT_GENERATION',
          ...(needsContext || Number(entry.contextLength) > 0 ? { capabilities: { contextLength: Number(entry.contextLength) } } : {}),
          ...(entry.slug ? { slug: entry.slug } : {}),
        }));
        try {
          await declare.mutateAsync({ service: capability, slug: effectiveSlug, body: { models }, tenantId: scope.tenantId });
        } catch (error) {
          const code = gatewayErrorCode(error);
          const details = (error as { details?: { slug?: string; suggestedSlug?: string; otherConnectionSlug?: string | null } }).details;
          if ((code === 'BYO_SLUG_TAKEN' || code === 'BYO_SLUG_SHADOWS_PLATFORM') && details?.suggestedSlug) {
            const clashing = mine.find((entry) => generatedSlug(entry) === details.slug) ?? mine[0]!;
            setClashes((current) => ({ ...current, [clashing.id]: { suggestedSlug: details.suggestedSlug!, otherSlug: details.otherConnectionSlug ?? null } }));
            setFixes([`Choose another name for ${clashing.wireModelId}`]);
            return;
          }
          setSaveProblem(problemOfError(error, host ?? undefined));
          return;
        }
      }

      toast.success(`${name.trim()} added`);
      router.push(providerHref(effectiveSlug));
    } finally {
      setSaving(false);
    }
  }

  function acceptSuggestion(entryId: string) {
    const clash = clashes[entryId];
    if (!clash) return;
    if (entryId.startsWith('manual-')) {
      const key = Number(entryId.slice('manual-'.length));
      setManual((current) => current.map((model) => (model.key === key ? { ...model, slug: clash.suggestedSlug } : model)));
    } else {
      setChoices((current) => ({ ...current, [entryId]: { ...current[entryId]!, slug: clash.suggestedSlug } }));
    }
    setClashes((current) => {
      const nextClashes = { ...current };
      delete nextClashes[entryId];
      return nextClashes;
    });
    setFixes((current) => current.filter((fix) => !fix.startsWith('Choose another name')));
  }

  function addAsCloud(vendorHost: string) {
    setVendorDialog(null);
    const guessed = vendorOfHost(vendorHost) ?? 'openai';
    setKind('cloud');
    changeVendor(guessed);
    try {
      setFieldValues((current) => ({ ...current, baseUrl: new URL(baseUrl.trim()).origin }));
    } catch {
      /* the address stays where it was */
    }
    setSaveProblem(null);
    setStep(1);
  }

  // ── Render ──

  return (
    <ScreenTemplate
      header={
        <PageHeader
          title="Add provider"
          meta={<span>Connect a model server your hospital runs, or your hospital’s own cloud account.</span>}
          actions={
            <Button asChild variant="outline">
              {/* The form footer has its own Cancel; this name keeps the two apart (WCAG 2.5.3: it still starts with the visible label). */}
              <Link href="/ai-providers" aria-label="Cancel and return to Providers">
                Cancel
              </Link>
            </Button>
          }
        />
      }
      statusBanner={scope.elevated ? <ProviderScopeNotice scope={scope} /> : undefined}
      toolbar={
        <ol className="flex flex-wrap gap-4 text-sm" aria-label="Steps">
          <li aria-current={step === 1 ? 'step' : undefined} className={step === 1 ? 'font-medium' : 'text-muted-foreground'}>
            1. Connect{step === 2 ? ' (done)' : ''}
          </li>
          <li aria-current={step === 2 ? 'step' : undefined} className={step === 2 ? 'font-medium' : 'text-muted-foreground'}>
            2. Test and choose models
          </li>
        </ol>
      }
    >
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        {step === 1 ? (
          <section aria-labelledby={`${uid}-step1`} className="flex flex-col gap-5">
            <h2 id={`${uid}-step1`} className="text-lg font-medium">
              Connect
            </h2>

            <fieldset className="flex flex-col gap-2" disabled={committed}>
              <legend className="mb-1 text-sm font-medium">What are you connecting?</legend>
              <RadioGroup value={kind} onValueChange={(value) => changeKind(value as Kind)} className="grid gap-3 md:grid-cols-2">
                <KindOption
                  id={`${uid}-kind-self`}
                  value="self-hosted"
                  title="Your own model server"
                  badge="Self-hosted"
                  description="Ollama, LM Studio, vLLM, llama.cpp or any server that speaks the OpenAI API. Runs on your hardware or in your hospital’s cloud."
                />
                <KindOption
                  id={`${uid}-kind-cloud`}
                  value="cloud"
                  title="Your own cloud account"
                  badge="Cloud"
                  description="Azure OpenAI, OpenAI, Anthropic, AWS Bedrock or Google Vertex AI, on your key and billed to your account. Receives pseudonymized text."
                />
              </RadioGroup>
            </fieldset>

            {kind === 'self-hosted' ? <RawPatientDataNotice variant="form" /> : null}

            {kind === 'self-hosted' ? (
              <Field id={`${uid}-type`} label="Server software" help={`${PROVIDER_TYPE_COPY[serverType].summary} HOPE talks to every type the same way, over the OpenAI API.`}>
                <NativeSelect id={`${uid}-type`} value={serverType} onChange={(event) => setServerType(event.target.value as ProviderTypeId)} aria-describedby={`${uid}-type-help`}>
                  {TENANT_SERVER_TYPES.map((type) => (
                    <NativeSelectOption key={type} value={type}>
                      {PROVIDER_TYPE_COPY[type].label}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Field>
            ) : (
              <Field id={`${uid}-vendor`} label="Cloud vendor" help={CLOUD_VENDOR_COPY[vendor].summary}>
                <NativeSelect
                  id={`${uid}-vendor`}
                  value={vendor}
                  disabled={committed}
                  onChange={(event) => changeVendor(event.target.value as CloudVendorId)}
                  aria-describedby={`${uid}-vendor-help`}
                >
                  {CLOUD_VENDOR_IDS.map((id) => (
                    <NativeSelectOption key={id} value={id}>
                      {CLOUD_VENDOR_COPY[id].label}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </Field>
            )}

            <Field id={`${uid}-name`} label="Name" help="Shown to your team when they choose a model for an agent or a task." error={stepOneErrors.name}>
              <Input
                id={`${uid}-name`}
                value={name}
                maxLength={120}
                placeholder="Ward Ollama server"
                aria-invalid={stepOneErrors.name ? true : undefined}
                aria-describedby={`${uid}-name-help${stepOneErrors.name ? ` ${uid}-name-error` : ''}`}
                onChange={(event) => changeName(event.target.value)}
              />
            </Field>

            <Field
              id={`${uid}-slug`}
              label="Endpoint id"
              help={
                kind === 'cloud' && vendorIsFirst
                  ? `Your hospital’s first ${CLOUD_VENDOR_COPY[vendor].label} account always uses the id “${vendor}”.`
                  : 'Permanent once saved. Lowercase letters, digits and hyphens. Rename the endpoint with its name instead.'
              }
              error={stepOneErrors.slug}
            >
              <Input
                id={`${uid}-slug`}
                className="font-mono"
                value={kind === 'cloud' && vendorIsFirst ? vendor : slug}
                readOnly={(kind === 'cloud' && vendorIsFirst) || committed}
                aria-invalid={stepOneErrors.slug ? true : undefined}
                aria-describedby={`${uid}-slug-help${stepOneErrors.slug ? ` ${uid}-slug-error` : ''}`}
                onChange={(event) => {
                  setSlugTouched(true);
                  setSlug(event.target.value);
                }}
              />
            </Field>

            {kind === 'self-hosted' ? (
              <>
                <Field
                  id={`${uid}-url`}
                  label="Address"
                  help="The base address of the OpenAI API on your server, usually ending in /v1. It must start with https:// and be reachable from the internet."
                  error={stepOneErrors.baseUrl}
                >
                  <Input
                    id={`${uid}-url`}
                    type="url"
                    inputMode="url"
                    autoComplete="off"
                    className="font-mono"
                    placeholder="https://llm.your-hospital.example/v1"
                    value={baseUrl}
                    aria-invalid={stepOneErrors.baseUrl || stepOneProblem ? true : undefined}
                    aria-describedby={`${uid}-url-help${stepOneErrors.baseUrl ? ` ${uid}-url-error` : ''}`}
                    onChange={(event) => {
                      setBaseUrl(event.target.value);
                      setStepOneProblem(null);
                      setAcknowledgedHost(null);
                    }}
                  />
                </Field>
                {stepOneProblem ? <ProblemCard problem={stepOneProblem} /> : null}

                <fieldset className="flex flex-col gap-2">
                  <legend className="mb-1 text-sm font-medium">Authentication</legend>
                  <RadioGroup value={authMode} onValueChange={(value) => setAuthMode(value as ProviderAuthMode)} className="grid gap-3 md:grid-cols-2">
                    <span className="flex items-start gap-2">
                      <RadioGroupItem id={`${uid}-auth-none`} value="none" aria-describedby={`${uid}-auth-none-help`} />
                      <span className="flex flex-col gap-0.5">
                        <Label htmlFor={`${uid}-auth-none`}>None</Label>
                        <span id={`${uid}-auth-none-help`} className="text-muted-foreground text-xs">
                          The server accepts requests without a key
                        </span>
                      </span>
                    </span>
                    <span className="flex items-start gap-2">
                      <RadioGroupItem id={`${uid}-auth-bearer`} value="bearer" aria-describedby={`${uid}-auth-bearer-help`} />
                      <span className="flex flex-col gap-0.5">
                        <Label htmlFor={`${uid}-auth-bearer`}>API key (Bearer token)</Label>
                        <span id={`${uid}-auth-bearer-help`} className="text-muted-foreground text-xs">
                          Sent as a Bearer token
                        </span>
                      </span>
                    </span>
                  </RadioGroup>
                </fieldset>
                {authMode === 'bearer' ? (
                  <KeyField uid={uid} label="API key" value={apiKey} onChange={setApiKey} error={stepOneErrors.apiKey} kept={committed} />
                ) : null}
              </>
            ) : (
              <>
                {cloud.fields.map((field) => (
                  <Field key={field.name} id={`${uid}-field-${field.name}`} label={field.label}>
                    <Input
                      id={`${uid}-field-${field.name}`}
                      placeholder={field.placeholder}
                      value={fieldValues[field.name] ?? ''}
                      onChange={(event) => setFieldValues((current) => ({ ...current, [field.name]: event.target.value }))}
                    />
                  </Field>
                ))}
                <KeyField uid={uid} label={cloud.keyLabel} value={apiKey} onChange={setApiKey} error={stepOneErrors.apiKey} kept={committed} />
              </>
            )}

            <fieldset className="flex flex-col gap-2" aria-describedby={stepOneErrors.capabilities ? `${uid}-cap-error` : undefined}>
              <legend className="mb-1 text-sm font-medium">What will your team use it for?</legend>
              <div className="grid gap-3 md:grid-cols-2">
                {SELF_HOSTED_CAPABILITIES.map((capability) => {
                  const available = offered.includes(capability);
                  const saved = savedRows.has(capability);
                  return (
                    <span key={capability} className="flex items-start gap-2">
                      <Checkbox
                        id={`${uid}-cap-${capability}`}
                        checked={capabilities.has(capability) && available}
                        disabled={!available || saved}
                        aria-describedby={`${uid}-cap-${capability}-help`}
                        onCheckedChange={(checked) =>
                          setCapabilities((current) => {
                            const nextSet = new Set(current);
                            if (checked === true) nextSet.add(capability);
                            else nextSet.delete(capability);
                            return nextSet;
                          })
                        }
                      />
                      <span className="flex flex-col gap-0.5">
                        <Label htmlFor={`${uid}-cap-${capability}`}>{CAPABILITY_LABELS[capability]}</Label>
                        <span id={`${uid}-cap-${capability}-help`} className="text-muted-foreground text-xs">
                          {available ? CAPABILITY_HINTS[capability] : `${CLOUD_VENDOR_COPY[vendor].label} doesn’t offer this`}
                        </span>
                      </span>
                    </span>
                  );
                })}
                <span className="flex items-start gap-2">
                  <Checkbox id={`${uid}-cap-embeddings`} checked={false} disabled aria-describedby={`${uid}-cap-embeddings-help`} />
                  <span className="flex flex-col gap-0.5">
                    <Label htmlFor={`${uid}-cap-embeddings`}>Embeddings</Label>
                    <span id={`${uid}-cap-embeddings-help`} className="text-muted-foreground text-xs">
                      Provided by HOPE, so it can’t be added here
                    </span>
                  </span>
                </span>
              </div>
              {stepOneErrors.capabilities ? (
                <p id={`${uid}-cap-error`} className="text-destructive text-sm">
                  {stepOneErrors.capabilities}
                </p>
              ) : null}
            </fieldset>

            <div className="flex flex-wrap justify-end gap-2">
              <Button asChild variant="outline">
                <Link href="/ai-providers">Cancel</Link>
              </Button>
              <Button onClick={next}>Next: test connection</Button>
            </div>
          </section>
        ) : (
          <section aria-labelledby={`${uid}-step2`} className="flex flex-col gap-5">
            <h2 id={`${uid}-step2`} className="text-lg font-medium">
              Test and choose models
            </h2>

            {fixes.length > 0 ? (
              <div role="alert" className="border-destructive/40 bg-destructive/5 flex flex-col gap-1 rounded-md border p-3 text-sm">
                <p className="font-medium">
                  {fixes.length} {fixes.length === 1 ? 'thing' : 'things'} to fix before saving
                </p>
                <ul className="list-disc pl-5">
                  {fixes.map((fix) => (
                    <li key={fix}>{fix}</li>
                  ))}
                </ul>
              </div>
            ) : null}

            <Card size="sm">
              <CardHeader>
                <CardTitle className="flex flex-wrap items-center gap-2 text-sm">
                  Connection test
                  {probe.isPending ? null : probeResult?.ok ? (
                    <StatusBadge label="Connected" colorRole="success" />
                  ) : probeProblem ? (
                    <StatusBadge label="Failed" colorRole="destructive" />
                  ) : null}
                </CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-3 text-sm">
                {probe.isPending ? (
                  <p className="flex items-center gap-2" role="status">
                    <Spinner /> Testing {host ?? typeLabel}…
                  </p>
                ) : (
                  <>
                    {probeResult?.ok && discovered.length > 0 ? (
                      <p>
                        {discovered.length} {discovered.length === 1 ? 'model' : 'models'} found at /v1/models
                      </p>
                    ) : null}
                    {testedAt ? <p className="text-muted-foreground text-xs">Tested {testedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</p> : null}
                  </>
                )}
                {probeProblem && !probe.isPending ? (
                  <ProblemCard
                    problem={probeProblem}
                    actions={
                      probeProblem.key === 'no-model-list' ? null : (
                        <>
                          <Button variant="outline" size="sm" onClick={() => setStep(1)}>
                            Edit address
                          </Button>
                          <Button variant="outline" size="sm" onClick={runTest}>
                            <IconRefresh aria-hidden />
                            Test again
                          </Button>
                        </>
                      )
                    }
                  />
                ) : null}
                {!probeProblem && !probe.isPending ? (
                  <div>
                    <Button variant="outline" size="sm" onClick={runTest}>
                      <IconRefresh aria-hidden />
                      Test again
                    </Button>
                  </div>
                ) : null}
              </CardContent>
            </Card>

            {discovered.length > 0 ? (
              <DiscoveredModels
                uid={uid}
                ids={discovered}
                choices={choices}
                clashes={clashes}
                capabilities={chosen}
                needsContext={needsContext}
                typeLabel={typeLabel}
                onChange={(id, choice) => setChoices((current) => ({ ...current, [id]: choice }))}
                onAccept={acceptSuggestion}
              />
            ) : null}

            {listingMissing ? (
              <ManualModels
                uid={uid}
                models={manual}
                clashes={clashes}
                capabilities={chosen}
                needsContext={needsContext}
                onChange={setManual}
                onAccept={acceptSuggestion}
              />
            ) : null}

            {kind === 'self-hosted' ? (
              <div className="border-warning/40 bg-warning/5 flex flex-col gap-2 rounded-md border p-3 text-sm">
                <p className="font-medium">Raw patient data · Confirm before saving</p>
                <p className="text-muted-foreground">
                  {name.trim() || 'This server'} will receive transcripts and notes with names, record numbers and other identifiers. Nothing is pseudonymized.
                </p>
                <span className="flex items-start gap-2">
                  <Checkbox id={`${uid}-raw`} checked={rawConfirmed} onCheckedChange={(checked) => setRawConfirmed(checked === true)} />
                  <Label htmlFor={`${uid}-raw`} className="font-normal">
                    I confirm this server is controlled by {scope.label} and approved to receive raw patient data.
                  </Label>
                </span>
              </div>
            ) : null}

            {needsReason ? (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${uid}-reason`}>Reason (required when acting for this tenant)</Label>
                <Textarea
                  id={`${uid}-reason`}
                  value={reason}
                  maxLength={GOVERNANCE_REASON_MAX}
                  className="min-h-16 resize-none"
                  aria-invalid={(reason.trim().length > 0 && !reasonOk) || undefined}
                  aria-describedby={`${uid}-reason-help`}
                  onChange={(event) => setReason(event.target.value)}
                />
                <p id={`${uid}-reason-help`} className={reason.trim().length > 0 && !reasonOk ? 'text-destructive text-sm' : 'text-muted-foreground text-xs'}>
                  {reason.trim().length > 0 && !reasonOk ? `Write at least ${GOVERNANCE_REASON_MIN} characters.` : 'Recorded and shown to the tenant’s admins.'}
                </p>
              </div>
            ) : null}

            {saveProblem ? <ProblemCard problem={saveProblem} /> : null}

            <p className="text-muted-foreground text-sm">
              Nothing changes for your team until you choose this endpoint’s models in an agent or as a task default.
            </p>

            <div className="flex flex-wrap justify-between gap-2">
              <Button variant="outline" onClick={() => setStep(1)} disabled={saving}>
                Back
              </Button>
              <Button onClick={() => void save()} disabled={saving || probe.isPending}>
                {saving ? <Spinner /> : null}
                Save endpoint
              </Button>
            </div>
          </section>
        )}

        <aside className="flex flex-col gap-3" aria-label={step === 1 ? 'Before you start' : 'Summary'}>
          {step === 1 ? (
            <BeforeYouStart kind={kind} />
          ) : (
            <Card size="sm">
              <CardHeader>
                <CardTitle className="text-sm">{name.trim() || 'New endpoint'}</CardTitle>
              </CardHeader>
              <CardContent>
                <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-sm">
                  <dt className="text-muted-foreground">Type</dt>
                  <dd>
                    {typeLabel} · {kind === 'cloud' ? 'Cloud' : 'Self-hosted'}
                  </dd>
                  {kind === 'self-hosted' ? (
                    <>
                      <dt className="text-muted-foreground">Address</dt>
                      <dd className="font-mono text-xs break-all">{baseUrl.trim()}</dd>
                      <dt className="text-muted-foreground">Authentication</dt>
                      <dd>{authMode === 'none' ? 'None' : 'API key'}</dd>
                    </>
                  ) : null}
                  <dt className="text-muted-foreground">Capabilities</dt>
                  <dd>{chosen.map((capability) => CAPABILITY_LABELS[capability]).join(', ')}</dd>
                  <dt className="text-muted-foreground">Patient data sent</dt>
                  <dd>{kind === 'cloud' ? 'Pseudonymized' : 'Raw, not pseudonymized'}</dd>
                </dl>
              </CardContent>
            </Card>
          )}
        </aside>
      </div>

      <VendorHostDialog
        host={vendorDialog}
        tenantLabel={scope.label}
        pending={saving}
        onCancel={() => setVendorDialog(null)}
        onSaveAsSelfHosted={(vendorHost) => {
          setVendorDialog(null);
          setAcknowledgedHost(vendorHost);
          void save(vendorHost);
        }}
        onAddAsCloud={addAsCloud}
      />
    </ScreenTemplate>
  );
}

// ── Pieces ────────────────────────────────────────────────────────────────────

function Field({ id, label, help, error, children }: { id: string; label: string; help?: string; error?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {help ? (
        <p id={`${id}-help`} className="text-muted-foreground text-xs">
          {help}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} className="text-destructive text-sm">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function KeyField({ uid, label, value, onChange, error, kept }: { uid: string; label: string; value: string; onChange: (value: string) => void; error?: string; kept: boolean }) {
  const id = `${uid}-key`;
  return (
    <Field id={id} label={label} help={kept ? 'Saved. Leave blank to keep it.' : 'Stored encrypted. It is never shown again after saving; you can replace it later.'} error={error}>
      <Input
        id={id}
        type="password"
        autoComplete="off"
        value={value}
        aria-invalid={error ? true : undefined}
        aria-describedby={`${id}-help${error ? ` ${id}-error` : ''}`}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  );
}

function KindOption({ id, value, title, badge, description }: { id: string; value: Kind; title: string; badge: string; description: string }) {
  return (
    <span className="has-[[data-state=checked]]:border-primary flex items-start gap-3 rounded-md border p-3">
      <RadioGroupItem id={id} value={value} className="mt-0.5" aria-describedby={`${id}-help`} />
      <span className="flex flex-col gap-1">
        <Label htmlFor={id} className="flex items-center gap-2">
          {title}
          <StatusBadge label={badge} colorRole={value === 'cloud' ? 'info' : 'neutral'} />
        </Label>
        <span id={`${id}-help`} className="text-muted-foreground text-xs">
          {description}
        </span>
      </span>
    </span>
  );
}

function BeforeYouStart({ kind }: { kind: Kind }) {
  return (
    <>
      <Card size="sm">
        <CardHeader>
          <CardTitle className="text-sm">Before you start</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-2 text-sm">
          {kind === 'self-hosted' ? (
            <>
              <p className="font-medium">Your server must</p>
              <ul className="list-disc space-y-1 pl-5">
                <li>Speak the OpenAI API: /v1/chat/completions, /v1/audio/transcriptions or /v1/audio/speech.</li>
                <li>Have a public https:// address with a valid certificate.</li>
                <li>Let HOPE connect through your firewall.</li>
              </ul>
              <p className="font-medium">Server inside your hospital network?</p>
              <p className="text-muted-foreground">Private addresses work only after HOPE support allows that exact address for your hospital.</p>
            </>
          ) : (
            <p className="text-muted-foreground">Requests to your cloud account are billed to it and receive pseudonymized text, never names or record numbers.</p>
          )}
        </CardContent>
      </Card>
      <Card size="sm">
        <CardHeader>
          <CardTitle className="text-sm">Next step</CardTitle>
        </CardHeader>
        <CardContent className="text-muted-foreground text-sm">
          HOPE tests the connection and lists the models it offers. Ollama and LM Studio don’t report a model’s context length over the OpenAI API, so
          you’ll type it in.
        </CardContent>
      </Card>
    </>
  );
}

function ClashNote({ clash, onAccept }: { clash: Clash; onAccept: () => void }) {
  return (
    <span className="flex flex-col items-start gap-1">
      <span className="text-destructive text-xs">
        Already used by a model on {clash.otherSlug ?? 'HOPE'}. Names must be unique in your hospital.
      </span>
      <Button variant="outline" size="sm" onClick={onAccept}>
        Use {clash.suggestedSlug}
      </Button>
    </span>
  );
}

function CapabilityPicker({ id, label, value, capabilities, onChange }: { id: string; label: string; value: Capability; capabilities: readonly Capability[]; onChange: (value: Capability) => void }) {
  if (capabilities.length <= 1) return <span>{CAPABILITY_LABELS[value]}</span>;
  return (
    <>
      <Label htmlFor={id} className="sr-only">
        {label}
      </Label>
      <NativeSelect id={id} value={value} onChange={(event) => onChange(event.target.value as Capability)}>
        {capabilities.map((capability) => (
          <NativeSelectOption key={capability} value={capability}>
            {CAPABILITY_LABELS[capability]}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </>
  );
}

function DiscoveredModels({
  uid,
  ids,
  choices,
  clashes,
  capabilities,
  needsContext,
  typeLabel,
  onChange,
  onAccept,
}: {
  uid: string;
  ids: readonly string[];
  choices: Record<string, ModelChoice>;
  clashes: Record<string, Clash>;
  capabilities: readonly Capability[];
  needsContext: boolean;
  typeLabel: string;
  onChange: (id: string, choice: ModelChoice) => void;
  onAccept: (id: string) => void;
}) {
  // TASK-1150 — the route declares at most MAX_DECLARED_MODELS per connection, so the step says it
  // before Save does: a search over what the server listed, and no tick past the limit.
  const [search, setSearch] = useState('');
  const query = search.trim().toLowerCase();
  const visible = ids.map((id, index) => ({ id, index })).filter(({ id }) => !query || id.toLowerCase().includes(query));
  const chosenCount = ids.filter((id) => choices[id]?.use).length;
  const full = chosenCount >= MAX_DECLARED_MODELS;
  const limitId = `${uid}-models-limit`;
  return (
    <section aria-labelledby={`${uid}-models`} className="flex flex-col gap-2">
      <h3 id={`${uid}-models`} className="font-medium">
        Choose the models your team can use
      </h3>
      {needsContext ? (
        <p className="text-muted-foreground text-sm">
          {typeLabel} doesn’t report context length over the OpenAI API. Type it from the model’s page, in tokens; HOPE uses it to keep long consultations
          within the limit.
        </p>
      ) : null}
      <div className="flex flex-col gap-1">
        <Label htmlFor={`${uid}-models-search`}>Search models</Label>
        <Input id={`${uid}-models-search`} value={search} onChange={(event) => setSearch(event.target.value)} autoComplete="off" />
      </div>
      <p className="text-muted-foreground text-sm" role="status">
        {chosenCount} of {MAX_DECLARED_MODELS} chosen
      </p>
      {full ? (
        <p id={limitId} className="text-sm">
          An endpoint can declare at most {MAX_DECLARED_MODELS} models. Untick one to choose another.
        </p>
      ) : null}
      {visible.length === 0 ? <p className="text-muted-foreground text-sm">No listed model matches this search.</p> : null}
      <ul className="divide-y rounded-md border">
        {visible.map(({ id, index }) => {
          const choice = choices[id] ?? { use: false, name: id, capability: capabilities[0] ?? 'llm', contextLength: '' };
          const clash = clashes[id];
          const base = `${uid}-m${index}`;
          return (
            <li key={id} className="grid items-start gap-3 p-3 md:grid-cols-[auto_minmax(0,1fr)_minmax(0,1fr)_auto_10rem]">
              <Checkbox
                id={`${base}-use`}
                checked={choice.use}
                aria-label={`Use ${id}`}
                disabled={full && !choice.use}
                aria-describedby={full && !choice.use ? limitId : undefined}
                onCheckedChange={(checked) => onChange(id, { ...choice, use: checked === true })}
              />
              <span className="font-mono text-sm break-all">{id}</span>
              <span className="flex flex-col gap-1">
                <Label htmlFor={`${base}-name`} className="sr-only">
                  Name in HOPE for {id}
                </Label>
                <Input id={`${base}-name`} value={choice.name} onChange={(event) => onChange(id, { ...choice, name: event.target.value })} />
                {choice.slug ? <span className="text-muted-foreground text-xs">Saved as {choice.slug}</span> : null}
                {clash ? <ClashNote clash={clash} onAccept={() => onAccept(id)} /> : null}
              </span>
              <CapabilityPicker
                id={`${base}-cap`}
                label={`Capability for ${id}`}
                value={choice.capability}
                capabilities={capabilities}
                onChange={(capability) => onChange(id, { ...choice, capability })}
              />
              {needsContext ? (
                <span className="flex flex-col gap-1">
                  <Label htmlFor={`${base}-ctx`} className="sr-only">
                    Context length for {id} (tokens)
                  </Label>
                  <Input
                    id={`${base}-ctx`}
                    inputMode="numeric"
                    placeholder="e.g. 128000"
                    value={choice.contextLength}
                    onChange={(event) => onChange(id, { ...choice, contextLength: event.target.value })}
                  />
                </span>
              ) : (
                <span />
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function ManualModels({
  uid,
  models,
  clashes,
  capabilities,
  needsContext,
  onChange,
  onAccept,
}: {
  uid: string;
  models: ManualModel[];
  clashes: Record<string, Clash>;
  capabilities: readonly Capability[];
  needsContext: boolean;
  onChange: (models: ManualModel[]) => void;
  onAccept: (id: string) => void;
}) {
  function update(key: number, patch: Partial<ManualModel>) {
    onChange(models.map((model) => (model.key === key ? { ...model, ...patch } : model)));
  }
  return (
    <section aria-labelledby={`${uid}-manual`} className="flex flex-col gap-2">
      <h3 id={`${uid}-manual`} className="font-medium">
        Type each model id
      </h3>
      {models.map((model, index) => {
        const clash = clashes[`manual-${model.key}`];
        const base = `${uid}-manual-${model.key}`;
        return (
          <div key={model.key} className="grid items-end gap-3 md:grid-cols-[minmax(0,1fr)_auto_10rem]">
            <span className="flex flex-col gap-1.5">
              <Label htmlFor={`${base}-id`}>Model id {index + 1}</Label>
              <Input id={`${base}-id`} className="font-mono" value={model.wireModelId} onChange={(event) => update(model.key, { wireModelId: event.target.value })} />
              {model.slug ? <span className="text-muted-foreground text-xs">Saved as {model.slug}</span> : null}
              {clash ? <ClashNote clash={clash} onAccept={() => onAccept(`manual-${model.key}`)} /> : null}
            </span>
            <CapabilityPicker
              id={`${base}-cap`}
              label={`Capability for model ${index + 1}`}
              value={model.capability}
              capabilities={capabilities}
              onChange={(capability) => update(model.key, { capability })}
            />
            {needsContext ? (
              <span className="flex flex-col gap-1.5">
                <Label htmlFor={`${base}-ctx`}>Context length for model {index + 1} (tokens)</Label>
                <Input id={`${base}-ctx`} inputMode="numeric" value={model.contextLength} onChange={(event) => update(model.key, { contextLength: event.target.value })} />
              </span>
            ) : (
              <span />
            )}
          </div>
        );
      })}
      <div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => onChange([...models, { key: Math.max(...models.map((model) => model.key)) + 1, wireModelId: '', capability: capabilities[0] ?? 'llm', contextLength: '' }])}
        >
          Add another model id
        </Button>
      </div>
    </section>
  );
}

