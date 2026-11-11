'use client';

import { useState } from 'react';
import { IconPlus } from '@tabler/icons-react';
import { cn } from '@arcaai/ui';
import { Badge } from '@arcaai/ui/components/shadcn/badge';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@arcaai/ui/components/shadcn/sheet';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@arcaai/ui/components/shadcn/tabs';
import type { ReleaseTarget, ServiceRow } from '../../api/workspace-types';
import { gib } from '../overview/overview-display';
import { ServiceScalingTab } from '../scaling/service-scaling-tab';
import {
  coresText,
  HEALTH_LABEL,
  HEALTH_TONE,
  healthDetail,
  loadLimitText,
  loadText,
  MODEL_STATE_LABEL,
  reservedText,
  usesText,
} from './services-display';

type SheetTab = 'resources' | 'models' | 'scaling' | 'activity';

export interface ServiceSheetProps {
  service: ServiceRow | null;
  services: ServiceRow[];
  onOpenChange: (open: boolean) => void;
  /** Opens the C2 release confirm (remove instance / unload). */
  onRelease: (target: ReleaseTarget) => void;
  /** Opens the C2 attach-model sheet for this service. */
  onAttach: (serviceKey: string) => void;
  /** Leaves the sheet for the Operations tab. */
  onOpenOperations: () => void;
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="font-mono text-sm tabular-nums">{value}</dd>
    </div>
  );
}

function ResourcesPanel({ service, onRelease, onEditReplicas }: { service: ServiceRow; onRelease: ServiceSheetProps['onRelease']; onEditReplicas: () => void }) {
  const placement = service.controls.placement;
  return (
    <div className="flex flex-col gap-4">
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Figure label="Replicas" value={service.replicas ? `${service.replicas.ready} of ${service.replicas.desired} ready` : '—'} />
        <Figure label="GPU memory" value={reservedText(service) ?? '—'} />
        <Figure label="CPU" value={coresText(service) ?? '—'} />
        <Figure label="Load now" value={[loadText(service), loadLimitText(service)].filter(Boolean).join(' · ')} />
      </dl>
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-medium">Cards</h3>
          {placement ? (
            <Button variant="outline" size="sm" onClick={onEditReplicas}>
              Edit replicas
            </Button>
          ) : null}
        </div>
        {service.resources.cards.length === 0 ? (
          <p className="text-muted-foreground text-sm">Runs on CPU only — no GPU card is reserved.</p>
        ) : (
          <ul aria-label="Cards" className="flex flex-col divide-y rounded-lg border">
            {service.resources.cards.map((card) => (
              <li key={card.index} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <span className="flex flex-col">
                  <span className="font-medium">GPU {card.index}</span>
                  <span className="text-muted-foreground text-xs">
                    {card.reservedMiB === null ? 'Engine manages its own memory' : `${gib(card.reservedMiB)} GiB reserved`}
                  </span>
                </span>
                {placement ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={`Remove instance on GPU ${card.index}`}
                    onClick={() => onRelease({ kind: 'instance', serviceKey: service.key, cardIndex: card.index })}
                  >
                    Remove instance
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {placement ? (
          <p className="text-muted-foreground text-xs">Replica and card changes go through a placement merge request and apply once it syncs.</p>
        ) : null}
      </div>
    </div>
  );
}

function ModelsPanel({
  service,
  services,
  onRelease,
  onAttach,
}: {
  service: ServiceRow;
  services: ServiceRow[];
  onRelease: ServiceSheetProps['onRelease'];
  onAttach: ServiceSheetProps['onAttach'];
}) {
  const uses = usesText(service, services);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-medium">Models</h3>
        {service.controls.attach ? (
          <Button variant="outline" size="sm" onClick={() => onAttach(service.key)}>
            <IconPlus aria-hidden />
            Attach model
          </Button>
        ) : null}
      </div>
      {service.models.length === 0 ? (
        <p className="text-muted-foreground text-sm">No local models.</p>
      ) : (
        <ul aria-label={`Models on ${service.name}`} className="flex flex-col divide-y rounded-lg border">
          {service.models.map((model) => (
            <li key={model.modelKey} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
              <span className="flex min-w-0 items-center gap-2">
                <span className="truncate font-mono text-sm">{model.modelKey}</span>
                <Badge variant="outline" className={cn(model.state === 'failed' && 'border-destructive/60 text-destructive-strong')}>
                  {MODEL_STATE_LABEL[model.state]}
                </Badge>
              </span>
              {service.controls.load && model.state === 'loaded' ? (
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`Unload ${model.modelKey}`}
                  onClick={() => onRelease({ kind: 'unload', serviceKey: service.key, modelKey: model.modelKey })}
                >
                  Unload…
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {uses ? <p className="text-muted-foreground text-sm">{uses}</p> : null}
    </div>
  );
}

/**
 * Service sheet (TASK-1178, board ModelResidency-Service): Resources · Models · Scaling · Activity for one
 * C-2 row. Scaling is lane C2's seam; release and attach open C2's dialogs through the parent.
 */
export function ServiceSheet({ service, services, onOpenChange, onRelease, onAttach, onOpenOperations }: ServiceSheetProps) {
  return (
    <Sheet open={service !== null} onOpenChange={onOpenChange}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-2xl">
        {service ? (
          <ServiceSheetBody
            key={service.key}
            service={service}
            services={services}
            onRelease={onRelease}
            onAttach={onAttach}
            onOpenOperations={onOpenOperations}
          />
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

function ServiceSheetBody({
  service,
  services,
  onRelease,
  onAttach,
  onOpenOperations,
}: Omit<ServiceSheetProps, 'service' | 'onOpenChange'> & { service: ServiceRow }) {
  const [tab, setTab] = useState<SheetTab>('resources');
  const detail = healthDetail(service);
  return (
    <>
      <SheetHeader className="pr-12">
        <SheetTitle>{service.name}</SheetTitle>
        <SheetDescription className="flex flex-wrap items-center gap-x-1 gap-y-1">
          <Badge variant="outline" className={HEALTH_TONE[service.health]}>
            {HEALTH_LABEL[service.health]}
          </Badge>
          <span className="font-mono">{service.key}</span>
          {service.replicas ? ` · ${service.replicas.ready} of ${service.replicas.desired} replicas ready` : null}
          {detail ? ` · ${detail}` : null}
        </SheetDescription>
      </SheetHeader>
      <Tabs value={tab} onValueChange={(next) => setTab(next as SheetTab)} className="px-4 pb-4">
        <TabsList variant="line" aria-label={`${service.name} sections`}>
          <TabsTrigger value="resources">Resources</TabsTrigger>
          <TabsTrigger value="models">
            Models
            <Badge variant="secondary">{service.models.length}</Badge>
          </TabsTrigger>
          <TabsTrigger value="scaling">Scaling</TabsTrigger>
          <TabsTrigger value="activity">Activity</TabsTrigger>
        </TabsList>
        <TabsContent value="resources" className="pt-2">
          <ResourcesPanel service={service} onRelease={onRelease} onEditReplicas={() => setTab('scaling')} />
        </TabsContent>
        <TabsContent value="models" className="pt-2">
          <ModelsPanel service={service} services={services} onRelease={onRelease} onAttach={onAttach} />
        </TabsContent>
        <TabsContent value="scaling" className="pt-2">
          <ServiceScalingTab service={service} />
        </TabsContent>
        <TabsContent value="activity" className="flex flex-col items-start gap-2 pt-2">
          <p className="text-muted-foreground text-sm">
            Loads, unloads, scaling and placement requests for every service are listed under Operations, newest first.
          </p>
          <Button variant="outline" size="sm" onClick={onOpenOperations}>
            Open Operations
          </Button>
        </TabsContent>
      </Tabs>
    </>
  );
}
