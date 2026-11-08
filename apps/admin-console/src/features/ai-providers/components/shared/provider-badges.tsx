'use client';

import { StatusDot } from '@arcaai/ui/components/metrics/status-dot';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { StatusBadge } from '@arcaai/ui/components/shared/status-badge';
import type { ProviderService } from '../../api/types';
import { PROVIDER_STATUS, capabilityLabel, type ProviderStatusKey } from '../../model/provider-catalogue';

/** A provider status: dot + word, never colour alone. */
export function ProviderStatusBadge({ status }: { status: ProviderStatusKey }) {
  const meta = PROVIDER_STATUS[status];
  return <StatusBadge label={meta.label} colorRole={meta.role} icon={<StatusDot colorRole={meta.role} size="sm" />} />;
}

/** The capabilities a provider serves, one outline badge each. */
export function CapabilityBadges({ capabilities }: { capabilities: readonly ProviderService[] }) {
  return (
    <span className="flex flex-wrap gap-1">
      {capabilities.map((service) => (
        <Badge key={service} variant="outline">
          {capabilityLabel(service)}
        </Badge>
      ))}
    </span>
  );
}
