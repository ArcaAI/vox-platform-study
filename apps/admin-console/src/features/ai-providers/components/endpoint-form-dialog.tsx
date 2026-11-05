'use client';

import { useId, useRef, useState, type RefObject } from 'react';
import { IconShieldExclamation, IconTestPipe } from '@tabler/icons-react';
import { toast } from 'sonner';
import { Alert, AlertDescription, AlertTitle } from '@arcaai/ui/components/shadcn/alert';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Checkbox } from '@arcaai/ui/components/shadcn/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@arcaai/ui/components/shadcn/dialog';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { RadioGroup, RadioGroupItem } from '@arcaai/ui/components/shadcn/radio-group';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { usePutProviderConnection, useTestProviderConnection } from '../api/hooks';
import {
  TENANT_SELF_HOST_PROVIDER_ID,
  authModeOf,
  gatewayErrorCode,
  isReservedConnectionSlug,
  isValidConnectionSlug,
  type ProviderAuthMode,
  type ProviderConnection,
  type ProviderService,
  type TestProviderConnectionResult,
  type UpsertProviderConnectionRequest,
} from '../api/types';
import { SELF_HOST_SERVICE_LABEL } from './self-host-labels';
import { TENANT_SELF_HOST_SERVICES } from './provider-meta';

const URL_REFUSAL_CODES = ['CONNECTION_CLOUD_VENDOR_HOST', 'CONNECTION_ENDPOINT_REQUIRED'];
/** A refusal that is about the address, whichever service answered it. */
const URL_REFUSAL_WORDS = /\b(url|host|address|https?|private|loopback|link-local|metadata|redirect)\b/i;

type SaveResult = { ok: true } | { ok: false; message: string; urlRelated: boolean; vendorHost?: boolean };

function hostnameOf(address: string): string | null {
  try {
    return new URL(address).hostname.toLowerCase().replace(/\.+$/, '');
  } catch {
    return null;
  }
}

/** A name turned into a legal connection id, as a suggestion only. */
function suggestSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63);
}

function describeFailure(error: unknown): { message: string; urlRelated: boolean; vendorHost?: boolean } {
  const message = error instanceof Error ? error.message : String(error);
  const code = gatewayErrorCode(error);
  if (code === 'TENANT_SELF_HOSTED_INFERENCE_DISABLED') {
    return {
      message: 'Self-hosted inference is not available for your organization. A platform administrator can turn it on.',
      urlRelated: false,
    };
  }
  return { message, vendorHost: code === 'CONNECTION_CLOUD_VENDOR_HOST' || /\bcloud vendor\b/i.test(message), urlRelated: (code !== undefined && URL_REFUSAL_CODES.includes(code)) || URL_REFUSAL_WORDS.test(message) };
}

/**
 * TASK-1150 AC-36 — add or edit ONE custom endpoint: a server the organization runs that follows the
 * OpenAI API.
 *
 * An endpoint is a connection per service it serves, all under the same slug, so this one form makes
 * one write per ticked service. That is a set of independent writes, not a transaction: a refusal on
 * one service leaves the others saved, and the form says so per service rather than closing on a
 * half-done result or rolling back work the admin can see. "Retry unsaved" writes only what is left.
 *
 * Three decisions worth keeping:
 *  - the key field exists only for a bearer token. With no key the gateway keeps a non-secret stand-in
 *    of its own, which this form never shows or asks for;
 *  - the patient-data notice is on the form itself (Q-1b), not behind a link;
 *  - "Test connection" is its own action. A failed test is information, not a gate: the server may be
 *    down tonight and still be the right address.
 */
export function EndpointFormDialog({
  open,
  onOpenChange,
  tenantId,
  initialService,
  takenSlugs,
  editing,
  returnFocusTo,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tenantId?: string;
  /** The service tab the admin was on: ticked by default on a new endpoint. */
  initialService: ProviderService;
  /** Slugs this tenant already uses for an endpoint, on any service: a duplicate would write over it. */
  takenSlugs: readonly string[];
  /** Present when editing: the endpoint's slug and the row it holds for each service it serves. */
  editing?: { slug: string; rows: Partial<Record<ProviderService, ProviderConnection>> };
  returnFocusTo?: RefObject<HTMLElement | null>;
}) {
  const uid = useId();
  const put = usePutProviderConnection();
  const probe = useTestProviderConnection();

  const served = editing ? TENANT_SELF_HOST_SERVICES.filter((service) => editing.rows[service]) : [];
  const firstRow = served.length > 0 ? editing!.rows[served[0]!] : undefined;

  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [baseUrl, setBaseUrl] = useState('');
  const [authMode, setAuthMode] = useState<ProviderAuthMode>('bearer');
  const [token, setToken] = useState('');
  const [vendorAcknowledged, setVendorAcknowledged] = useState(false);
  const [services, setServices] = useState<ReadonlySet<ProviderService>>(new Set([initialService]));
  const [formError, setFormError] = useState<string | null>(null);
  const [results, setResults] = useState<Partial<Record<ProviderService, SaveResult>>>({});
  const [probeResult, setProbeResult] = useState<{ result?: TestProviderConnectionResult; error?: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const handedBack = useRef(false);

  // Re-seed on each open: a dialog that reopens holding the last attempt would describe a row the
  // admin is no longer editing.
  const [openedFor, setOpenedFor] = useState(false);
  if (open !== openedFor) {
    setOpenedFor(open);
    if (open) {
      setName(firstRow?.name ?? '');
      setSlug(editing?.slug ?? '');
      setSlugTouched(Boolean(editing));
      setBaseUrl(firstRow?.baseUrl ?? '');
      setAuthMode(firstRow ? authModeOf(firstRow) : 'bearer');
      setToken('');
      setVendorAcknowledged(false);
      setServices(new Set(editing ? served : [initialService]));
      setFormError(null);
      setResults({});
      setProbeResult(null);
      put.reset();
      probe.reset();
    }
  }

  const failed = Object.entries(results).filter((entry): entry is [ProviderService, Extract<SaveResult, { ok: false }>] => entry[1]?.ok === false);
  const urlError = failed.find(([, result]) => result.urlRelated);
  const vendorRefused = failed.some(([, result]) => result.vendorHost);
  const anySaved = Object.values(results).some((result) => result?.ok === true);
  const pending = saving || probe.isPending;

  /** A bearer endpoint needs a token for any service that holds none yet. */
  const tokenRequired = authMode === 'bearer' && [...services].some((service) => !editing?.rows[service]?.hasKey);
  const keepsStoredToken = authMode === 'bearer' && !tokenRequired && Boolean(editing);

  function validate(): string | null {
    if (!name.trim()) return 'Enter a name.';
    if (!editing) {
      const value = slug.trim();
      if (!value) return 'Enter a connection id.';
      if (!isValidConnectionSlug(value)) return 'Use 2–63 lowercase letters, digits or hyphens, starting with a letter or digit.';
      if (isReservedConnectionSlug(value)) return `“${value}” is reserved: it names a provider. Choose a name of your own, such as “research-gpu”.`;
      if (takenSlugs.includes(value)) return `This tenant already has an endpoint called “${value}”.`;
    }
    const address = baseUrl.trim();
    if (!address) return 'Enter the base URL.';
    if (!/^https:\/\//i.test(address)) return 'The address must start with https://. A server on a private network needs the platform to approve its address first.';
    if (authMode === 'bearer' && tokenRequired && !token.trim()) return 'Enter the bearer token, or choose No key.';
    if (services.size === 0) return 'Tick at least one service this endpoint serves.';
    return null;
  }

  function bodyFor(service: ProviderService): Omit<UpsertProviderConnectionRequest, 'expectedVersion'> {
    const existing = editing?.rows[service];
    return {
      ...(existing ? {} : { provider: TENANT_SELF_HOST_PROVIDER_ID, enabled: true }),
      name: name.trim(),
      baseUrl: baseUrl.trim(),
      // Echo the stored envelope so saving never wipes an extra this form has no field for.
      extraJson: {
        ...(existing?.extraJson ?? {}),
        authMode,
        ...(vendorAcknowledged ? { acknowledgedCloudVendorHost: hostnameOf(baseUrl.trim()) ?? '' } : {}),
      },
      ...(authMode === 'bearer' && token.trim() ? { apiKey: token.trim() } : {}),
    };
  }

  async function save() {
    setFormError(null);
    const refusal = validate();
    if (refusal) {
      setFormError(refusal);
      return;
    }
    if (vendorRefused && !vendorAcknowledged) {
      setFormError('Tick the acknowledgement above the buttons to save this cloud vendor as a self-hosted endpoint.');
      return;
    }
    const connectionSlug = (editing?.slug ?? slug).trim();
    // Only what is not saved yet: a retry must not write a service twice.
    const targets = TENANT_SELF_HOST_SERVICES.filter((service) => services.has(service) && results[service]?.ok !== true);

    setSaving(true);
    const settled = await Promise.allSettled(
      targets.map((service) =>
        put.mutateAsync({
          service,
          slug: connectionSlug,
          body: bodyFor(service),
          etag: editing?.rows[service] ? `"${editing.rows[service]!.version}"` : null,
          tenantId,
        }),
      ),
    );
    setSaving(false);

    const next: Partial<Record<ProviderService, SaveResult>> = { ...results };
    settled.forEach((outcome, index) => {
      const service = targets[index]!;
      next[service] = outcome.status === 'fulfilled' ? { ok: true } : { ok: false, ...describeFailure(outcome.reason) };
    });
    setResults(next);

    if ([...services].every((service) => next[service]?.ok === true)) {
      toast.success(`Custom endpoint “${name.trim()}” saved`);
      handedBack.current = true;
      onOpenChange(false);
    }
  }

  function testConnection() {
    setFormError(null);
    const address = baseUrl.trim();
    if (!address) {
      setFormError('Enter the base URL to test.');
      return;
    }
    const service = TENANT_SELF_HOST_SERVICES.find((candidate) => services.has(candidate)) ?? initialService;
    const connectionSlug = editing?.slug ?? (isValidConnectionSlug(slug.trim()) ? slug.trim() : TENANT_SELF_HOST_PROVIDER_ID);
    setProbeResult(null);
    probe.mutate(
      {
        service,
        slug: connectionSlug,
        body: {
          ...(editing ? {} : { provider: TENANT_SELF_HOST_PROVIDER_ID }),
          baseUrl: address,
          authMode,
          ...(authMode === 'bearer' && token.trim() ? { apiKey: token.trim() } : {}),
        },
        tenantId,
      },
      {
        onSuccess: (result) => setProbeResult({ result }),
        onError: (error) => setProbeResult({ error: error.message }),
      },
    );
  }

  const probeText = probeResult?.error
    ? `Could not run the test: ${probeResult.error} You can still save.`
    : probeResult?.result
      ? !probeResult.result.ok
        ? `Could not connect: ${probeResult.result.message} You can still save.`
        : probeResult.result.discoveredModels && probeResult.result.discoveredModels.length > 0
          ? `Reachable. ${probeResult.result.discoveredModels.length} model${probeResult.result.discoveredModels.length === 1 ? '' : 's'} listed. Add them from the endpoint once it is saved.`
          : 'Reachable, but this server does not list its models. You can type model ids by hand once it is saved.'
      : null;

  const urlHelpId = `${uid}-url-help`;
  const urlErrorId = `${uid}-url-error`;

  return (
    <Dialog open={open} onOpenChange={(next) => !pending && onOpenChange(next)}>
      <DialogContent
        className="flex max-h-[90svh] flex-col overflow-y-auto sm:max-w-lg"
        onCloseAutoFocus={(event) => {
          if (handedBack.current) {
            handedBack.current = false;
            return;
          }
          event.preventDefault();
          returnFocusTo?.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{editing ? 'Edit custom endpoint' : 'Add custom endpoint'}</DialogTitle>
          <DialogDescription>A server your organization runs that follows the OpenAI API, for the services you tick below.</DialogDescription>
        </DialogHeader>

        <Alert role="note">
          <IconShieldExclamation aria-hidden />
          <AlertTitle>Patient data goes to this server</AlertTitle>
          <AlertDescription>
            Requests to this endpoint carry patient data with no redaction. Only add a server your organization controls.
          </AlertDescription>
        </Alert>

        <form
          className="flex flex-col gap-4"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${uid}-name`}>Name</Label>
            <Input
              id={`${uid}-name`}
              autoFocus
              value={name}
              maxLength={120}
              placeholder="Research GPU box"
              onChange={(event) => {
                setName(event.target.value);
                if (!slugTouched) setSlug(suggestSlug(event.target.value));
              }}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${uid}-slug`}>Connection id</Label>
            <Input
              id={`${uid}-slug`}
              value={slug}
              readOnly={Boolean(editing)}
              placeholder="research-gpu"
              className="font-mono"
              aria-describedby={`${uid}-slug-help`}
              onChange={(event) => {
                setSlugTouched(true);
                setSlug(event.target.value);
              }}
            />
            <p id={`${uid}-slug-help`} className="text-muted-foreground text-xs">
              Permanent. Lowercase letters, digits and hyphens. It names this endpoint in every model it serves; rename the label above instead.
            </p>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${uid}-url`}>Base URL</Label>
            <Input
              id={`${uid}-url`}
              type="url"
              inputMode="url"
              autoComplete="off"
              value={baseUrl}
              placeholder="https://inference.example.org/v1"
              aria-invalid={urlError ? true : undefined}
              aria-describedby={urlError ? `${urlHelpId} ${urlErrorId}` : urlHelpId}
              onChange={(event) => {
                setBaseUrl(event.target.value);
                setVendorAcknowledged(false);
              }}
            />
            <p id={urlHelpId} className="text-muted-foreground text-xs">
              The address that ends in <span className="font-mono">/v1</span>. It must be https and reachable from the internet.
            </p>
            {urlError ? (
              <p id={urlErrorId} className="text-destructive text-xs">
                {SELF_HOST_SERVICE_LABEL[urlError[0]]}: {urlError[1].message}
              </p>
            ) : null}
          </div>

          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">Authentication</legend>
            <RadioGroup value={authMode} onValueChange={(value) => setAuthMode(value as ProviderAuthMode)} className="flex flex-wrap gap-4">
              <span className="flex items-center gap-2">
                <RadioGroupItem id={`${uid}-auth-none`} value="none" />
                <Label htmlFor={`${uid}-auth-none`}>No key</Label>
              </span>
              <span className="flex items-center gap-2">
                <RadioGroupItem id={`${uid}-auth-bearer`} value="bearer" />
                <Label htmlFor={`${uid}-auth-bearer`}>Bearer token</Label>
              </span>
            </RadioGroup>
            {authMode === 'bearer' ? (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${uid}-token`}>Token</Label>
                <Input
                  id={`${uid}-token`}
                  type="password"
                  autoComplete="off"
                  value={token}
                  placeholder={keepsStoredToken ? 'Stored token kept' : 'Token the server expects'}
                  aria-describedby={`${uid}-token-help`}
                  onChange={(event) => setToken(event.target.value)}
                />
                <p id={`${uid}-token-help`} className="text-muted-foreground text-xs">
                  {keepsStoredToken ? 'Leave blank to keep the stored token.' : 'Stored encrypted. It is never shown again.'}
                </p>
              </div>
            ) : null}
          </fieldset>

          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">Services this endpoint serves</legend>
            <div className="flex flex-wrap gap-4">
              {TENANT_SELF_HOST_SERVICES.map((service) => {
                const alreadyServed = Boolean(editing?.rows[service]);
                return (
                  <span key={service} className="flex items-center gap-2">
                    <Checkbox
                      id={`${uid}-svc-${service}`}
                      checked={services.has(service)}
                      // A served service is removed from its own tab, where its models are shown.
                      disabled={alreadyServed}
                      onCheckedChange={(checked) =>
                        setServices((current) => {
                          const next = new Set(current);
                          if (checked === true) next.add(service);
                          else next.delete(service);
                          return next;
                        })
                      }
                    />
                    <Label htmlFor={`${uid}-svc-${service}`}>{SELF_HOST_SERVICE_LABEL[service]}</Label>
                  </span>
                );
              })}
            </div>
            {editing ? <p className="text-muted-foreground text-xs">To stop serving a service, remove the endpoint from that service’s tab.</p> : null}
          </fieldset>

          {formError ? (
            <p className="text-destructive text-xs" role="alert">
              {formError}
            </p>
          ) : null}

          {failed.length > 0 ? (
            <div className="text-destructive-strong flex flex-col gap-1 text-xs" role="alert">
              {TENANT_SELF_HOST_SERVICES.filter((service) => results[service]).map((service) => {
                const result = results[service]!;
                return (
                  <p key={service}>
                    {SELF_HOST_SERVICE_LABEL[service]}: {result.ok ? 'saved' : `not saved — ${result.message}`}
                  </p>
                );
              })}
            </div>
          ) : null}

          {vendorRefused ? (
            <span className="flex items-start gap-2">
              <Checkbox id={`${uid}-vendor-ack`} checked={vendorAcknowledged} onCheckedChange={(checked) => setVendorAcknowledged(checked === true)} />
              <Label htmlFor={`${uid}-vendor-ack`} className="text-xs font-normal">
                I understand this is a cloud vendor and it will receive patient data with no pseudonymization.
              </Label>
            </span>
          ) : null}

          {probeText ? (
            <p role="status" aria-label="Test result" className="text-muted-foreground text-xs">
              {probeText}
            </p>
          ) : null}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={pending}>
              {anySaved ? 'Close' : 'Cancel'}
            </Button>
            <Button type="button" variant="outline" onClick={testConnection} disabled={pending}>
              {probe.isPending ? <Spinner /> : <IconTestPipe aria-hidden />}
              Test connection
            </Button>
            <Button type="submit" disabled={pending}>
              {saving ? <Spinner /> : null}
              {failed.length > 0 ? 'Retry unsaved' : 'Save endpoint'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
