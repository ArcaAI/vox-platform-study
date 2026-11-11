'use client';

/**
 * TASK-1178 C-5 SEAM — placeholder committed at gate G-1 (2026-11-12) so the tab shell (lane C1)
 * can import it. Lane C2 replaces the body; the export name and props are frozen.
 */
import type { ServiceRow } from '../../api/workspace-types';

export interface ServiceScalingTabProps {
  service: ServiceRow;
}

export function ServiceScalingTab({ service }: ServiceScalingTabProps) {
  return <div data-slot="service-scaling-tab" data-service={service.key} />;
}
