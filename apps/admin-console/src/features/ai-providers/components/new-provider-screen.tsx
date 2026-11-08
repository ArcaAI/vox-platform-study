'use client';

import { RegisterProviderWizard } from './platform/register-provider-wizard';
import { ScopeSkeleton } from './shared/scope-skeleton';
import { AddEndpointWizard } from './tenant/add-endpoint-wizard';
import { useProviderScope } from './use-provider-scope';

/** `/ai-providers/new`: Register provider (platform) or Add endpoint (tenant). */
export function NewProviderScreen() {
  const scope = useProviderScope();
  if (scope.isLoading) return <ScopeSkeleton />;
  return scope.tier === 'platform' ? <RegisterProviderWizard /> : <AddEndpointWizard scope={scope} />;
}
