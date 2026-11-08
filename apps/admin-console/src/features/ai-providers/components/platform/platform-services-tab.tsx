'use client';

import { SYSTEM_TENANT_ID } from '@/shared/catalog';
import type { ProviderService } from '../../api/types';
import { ProviderCredentialCard } from '../provider-credential-card';
import { DEPLOYMENT_REPOSITORY_CARD, DEPLOYMENT_REPOSITORY_SECTION_ID, MODEL_REGISTRY_CARDS } from '../provider-meta';

/**
 * The platform services that are not inference providers: the weight store and Hugging Face Hub the
 * platform fetches model weights with, and the deployment repository vLLM placement commits to.
 * Kept on the Providers page (the redesign boards cover inference providers only) so these rows stay
 * editable; `/ai-providers#deployment-repository` opens this tab.
 */
export function PlatformServicesTab() {
  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-3" aria-labelledby="model-registry">
        <div>
          <h2 id="model-registry" className="text-sm font-medium">
            Model weights
          </h2>
          <p className="text-muted-foreground text-xs">Credentials HOPE uses to fetch model weights, not to run inference. Set once, for every tenant.</p>
        </div>
        <div className="grid gap-4 lg:grid-cols-2">
          {MODEL_REGISTRY_CARDS.map((meta) => (
            <ProviderCredentialCard
              key={meta.id}
              service={'model-registry' satisfies ProviderService}
              meta={meta}
              tenantId={SYSTEM_TENANT_ID}
              tier="platform"
              resettable
            />
          ))}
        </div>
      </section>
      <section className="flex flex-col gap-3" aria-labelledby={DEPLOYMENT_REPOSITORY_SECTION_ID}>
        <div>
          <h2 id={DEPLOYMENT_REPOSITORY_SECTION_ID} className="text-sm font-medium">
            Deployment repository (GitLab)
          </h2>
          <p className="text-muted-foreground text-xs">Where vLLM GPU placement is committed, through a merge request Argo then syncs. The token is never shown again after it is saved.</p>
        </div>
        <div className="grid gap-4 lg:grid-cols-2">
          <ProviderCredentialCard service={'deployment' satisfies ProviderService} meta={DEPLOYMENT_REPOSITORY_CARD} tenantId={SYSTEM_TENANT_ID} tier="platform" resettable />
        </div>
      </section>
    </div>
  );
}
