'use client';

import { Separator } from '@arcaai/ui/components/shadcn/separator';
import type { ProviderService, ReadinessEngine } from '../api/types';
import { useInferenceReadiness } from '../api/hooks';
import { ProviderCredentialCard } from './provider-credential-card';
import { ProviderCredentialsTabs } from './provider-credentials-tabs';
import { ProviderKindTabs } from './provider-kind-tabs';
import { BUILT_IN_PROVIDER_ENTRIES, DEPLOYMENT_REPOSITORY_CARD, DEPLOYMENT_REPOSITORY_SECTION_ID, MODEL_REGISTRY_CARDS } from './provider-meta';

/**
 * `lmstudio` is the alias some seeded rows still carry beside `lm-studio`, and
 * the readiness sweep folds one into the other. Matching on both keeps a card
 * from reading "not measured" because the snapshot spelled it the other way.
 */
function readinessFor(engines: readonly ReadinessEngine[] | undefined, provider: string): ReadinessEngine | undefined {
  if (!engines) return undefined;
  const aliases = provider === 'lm-studio' ? ['lm-studio', 'lmstudio'] : [provider];
  return engines.find((engine) => aliases.includes(engine.provider));
}

function SectionHeading({ id, title, description }: { id: string; title: string; description: string }) {
  return (
    <div>
      <h2 id={id} className="text-sm font-medium">
        {title}
      </h2>
      <p className="text-muted-foreground text-xs">{description}</p>
    </div>
  );
}

/**
 * THE PLATFORM VIEW of `/ai-providers` (TASK-932 §3.5).
 *
 * Three sections, in the order a platform admin needs them, and the split is not
 * cosmetic — the three answer different questions and only one of them is about
 * a tenant at all:
 *
 *  1. **Built-in inference services.** The engines this deployment RUNS. Their
 *     SYSTEM rows have always existed (the seed writes them, `apps/text`
 *     resolves its base URL from them), but the screen mirrored
 *     `CLOUD_BYO_PROVIDERS` — the list of what a TENANT may bring — so the
 *     endpoints an operator most needs to change had an API and no button. This
 *     section is that button, plus the readiness the sweep already measures and
 *     a reset to the shipped default.
 *  2. **Platform default cloud connections.** The vendor accounts the PLATFORM
 *     pays for, which a tenant inherits when it has no opinion of its own. Same
 *     cards a tenant sees, one tier up.
 *  3. **Model registry.** The weight-FETCH plane, which is not inference at all:
 *     a Hugging Face token for gated repos, and the object store the weights
 *     live in. Blank is a configured state here, not an absence — see the card.
 *  4. **Deployment repository (GitLab)** (TASK-1165 lane T). The repo the vLLM placement service
 *     commits GPU placement to, and the access token it commits with. The placement UI links here
 *     (`#deployment-repository`) whenever the token is missing or the connection is off.
 *
 * Built-ins come FIRST deliberately: the owner's report was that the weight
 * store and the engines were unfindable, and a tab bar whose first tab is a
 * vendor account is where they were hiding.
 */
export function PlatformProviderSections({ tenantId, enabled = true }: { tenantId?: string; enabled?: boolean }) {
  // Readiness is an OBSERVATION, never a gate: a failed or cold read leaves the
  // cards without a badge, and every control on them keeps working.
  const readiness = useInferenceReadiness(enabled);
  const engines = readiness.data?.engines;

  const builtIn = (
    <section className="flex flex-col gap-3" aria-labelledby="built-in-inference">
      <SectionHeading
        id="built-in-inference"
        title="Built-in inference services"
        description="Engines this platform runs itself — completions and embeddings. Endpoint and availability are platform configuration: tenants see these by name and status only, and no tenant can bring an account for one. A tenant’s own servers are added under that tenant, not here."
      />
      <div className="grid gap-4 lg:grid-cols-2">
        {/*
          Each card is written against its OWN service (TASK-952 D-1c). This was
          a literal `service="llm"` while every platform-managed card happened to
          be an LLM engine; `embeddings:tei-embed` is platform-managed too, and
          under the old literal its endpoint and model would have been written to
          an `llm:tei-embed` row that nothing resolves.
        */}
        {BUILT_IN_PROVIDER_ENTRIES.map(({ service, meta }) => (
          <ProviderCredentialCard
            key={`${service}:${meta.id}`}
            service={service satisfies ProviderService}
            meta={meta}
            tenantId={tenantId}
            tier="platform"
            readiness={readinessFor(engines, meta.id)}
            resettable
            enabled={enabled}
          />
        ))}
      </div>
    </section>
  );

  const cloud = (
    <section className="flex flex-col gap-3" aria-labelledby="platform-cloud">
      <SectionHeading
        id="platform-cloud"
        title="Platform default cloud connections"
        description="Vendor accounts the platform pays for. A tenant with no connection of its own inherits these; a tenant with its own key wins outright; a tenant that disables one vetoes it in both tiers."
      />
      <ProviderCredentialsTabs tenantId={tenantId} tier="platform" enabled={enabled} />
    </section>
  );

  return (
    <div className="flex flex-col gap-6">
      {/*
        TASK-1150 AC-34: Self-hosted or Cloud first. There is no custom-endpoint
        section on this tier: a tenant's own OpenAI-compatible server is a tenant
        row, and the gateway refuses it under SYSTEM (`TENANT_SELF_HOST_ONLY`).
      */}
      <ProviderKindTabs defaultKind="self-hosted" selfHosted={builtIn} cloud={cloud} />

      <Separator />

      <section className="flex flex-col gap-3" aria-labelledby="model-registry">
        <SectionHeading
          id="model-registry"
          title="Model registry (built-in)"
          description="Credentials the platform uses to FETCH model weights — not to run inference. Set once, for every tenant."
        />
        <div className="grid gap-4 lg:grid-cols-2">
          {MODEL_REGISTRY_CARDS.map((meta) => (
            <ProviderCredentialCard
              key={meta.id}
              service={'model-registry' satisfies ProviderService}
              meta={meta}
              tenantId={tenantId}
              tier="platform"
              resettable
              enabled={enabled}
            />
          ))}
        </div>
      </section>

      <Separator />

      <section className="flex flex-col gap-3" aria-labelledby={DEPLOYMENT_REPOSITORY_SECTION_ID}>
        <SectionHeading
          id={DEPLOYMENT_REPOSITORY_SECTION_ID}
          title="Deployment repository (GitLab)"
          description="Where vLLM GPU placement is committed, through a merge request Argo then syncs. Platform-wide: the token is used by the gateway only and is never shown again after it is saved."
        />
        <div className="grid gap-4 lg:grid-cols-2">
          <ProviderCredentialCard
            service={'deployment' satisfies ProviderService}
            meta={DEPLOYMENT_REPOSITORY_CARD}
            tenantId={tenantId}
            tier="platform"
            resettable
            enabled={enabled}
          />
        </div>
      </section>
    </div>
  );
}
