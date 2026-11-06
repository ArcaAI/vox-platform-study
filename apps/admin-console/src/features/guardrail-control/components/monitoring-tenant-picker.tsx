'use client';

import { useState } from 'react';
import { IconCheck, IconSelector } from '@tabler/icons-react';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@arcaai/ui/components/shadcn/command';
import { Popover, PopoverContent, PopoverTrigger } from '@arcaai/ui/components/shadcn/popover';
import { Skeleton } from '@arcaai/ui/components/shadcn/skeleton';
import { SYSTEM_TENANT_ID, type GuardrailTenantOption } from '../api/types';
import { tenantLabel } from './guardrail-control-logic';

/** Choose one tenant by name, or all of them (`''`). SYSTEM is a config tier, not a tenant, so it is not offered. */
export function MonitoringTenantPicker({
  id,
  value,
  tenants,
  loading,
  unavailable,
  tenantNames,
  onChange,
}: {
  id: string;
  value: string;
  tenants: readonly GuardrailTenantOption[];
  loading: boolean;
  unavailable: boolean;
  tenantNames: ReadonlyMap<string, string>;
  onChange: (tenantId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const choose = (tenantId: string) => {
    onChange(tenantId);
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button id={id} type="button" variant="outline" role="combobox" aria-haspopup="listbox" aria-expanded={open} className="w-64 justify-between">
          <span className="truncate">{value ? tenantLabel(value, tenantNames) : 'All tenants'}</span>
          <IconSelector aria-hidden="true" className="size-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[--radix-popover-trigger-width] min-w-64 p-0">
        <Command>
          <CommandInput placeholder="Search tenants…" />
          <CommandList>
            <CommandEmpty>No tenant found.</CommandEmpty>
            <CommandGroup>
              <CommandItem value="All tenants" onSelect={() => choose('')}>
                <span className="flex-1 truncate">All tenants</span>
                {value === '' ? <IconCheck aria-hidden="true" className="size-4" /> : null}
              </CommandItem>
              {tenants
                .filter((tenant) => tenant.id !== SYSTEM_TENANT_ID)
                .map((tenant) => (
                  <CommandItem key={tenant.id} value={`${tenant.name} ${tenant.key}`} onSelect={() => choose(tenant.id)}>
                    <span className="flex-1 truncate">{tenant.name}</span>
                    <span className="text-muted-foreground font-mono text-xs">{tenant.key}</span>
                    {value === tenant.id ? <IconCheck aria-hidden="true" className="size-4" /> : null}
                  </CommandItem>
                ))}
            </CommandGroup>
            {loading ? (
              <div className="flex flex-col gap-2 p-2" aria-hidden>
                <Skeleton className="h-6 w-full" />
                <Skeleton className="h-6 w-full" />
              </div>
            ) : null}
            {unavailable ? <p className="text-muted-foreground px-3 py-2 text-xs">Tenant names could not be loaded.</p> : null}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
