'use client';

import { useId, useState } from 'react';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Checkbox } from '@arcaai/ui/components/shadcn/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@arcaai/ui/components/shadcn/dialog';
import { Input } from '@arcaai/ui/components/shadcn/input';
import { Label } from '@arcaai/ui/components/shadcn/label';
import { DIALOG_SIZE_CLASS } from '@/shared/dialog/dialog-size';

/**
 * TASK-1150 — which of a provider's listed models to add, when it lists more than the connection
 * has room for. Each one becomes a registry entry, so the admin chooses rather than the list order.
 */
export function DeriveModelsDialog({
  label,
  candidates,
  room,
  hasDeclared,
  onAdd,
  onClose,
}: {
  label: string;
  /** Listed by the provider and not yet on this connection. */
  candidates: string[];
  /** How many more models this connection may declare. */
  room: number;
  hasDeclared: boolean;
  onAdd: (ids: string[]) => void;
  onClose: () => void;
}) {
  const uid = useId();
  const [search, setSearch] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  const query = search.trim().toLowerCase();
  const visible = query ? candidates.filter((id) => id.toLowerCase().includes(query)) : candidates;
  const full = chosen.length >= room;

  function toggle(id: string, checked: boolean) {
    setChosen((current) => (checked ? [...current, id] : current.filter((value) => value !== id)));
  }

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className={DIALOG_SIZE_CLASS.lg}>
        <DialogHeader>
          <DialogTitle>Choose models from {label}</DialogTitle>
          <DialogDescription>
            {candidates.length} models listed that this connection does not declare yet. Choose up to {room}
            {hasDeclared ? ' more' : ''}; each one becomes a model your agents can bind.
          </DialogDescription>
        </DialogHeader>
        <div className="flex shrink-0 flex-col gap-1">
          <Label htmlFor={`${uid}-search`}>Search models</Label>
          <Input id={`${uid}-search`} value={search} onChange={(event) => setSearch(event.target.value)} autoComplete="off" />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {visible.length === 0 ? <p className="text-muted-foreground text-sm">No listed model matches this search.</p> : null}
          <ul className="flex flex-col">
            {visible.map((id, index) => {
              const checked = chosen.includes(id);
              return (
                <li key={id} className="flex min-h-8 items-center gap-2">
                  <Checkbox
                    id={`${uid}-${index}`}
                    checked={checked}
                    disabled={full && !checked}
                    onCheckedChange={(next) => toggle(id, next === true)}
                  />
                  <Label htmlFor={`${uid}-${index}`} className="font-mono text-xs font-normal break-all">
                    {id}
                  </Label>
                </li>
              );
            })}
          </ul>
        </div>
        <DialogFooter className="items-center">
          <p className="text-muted-foreground mr-auto text-xs" role="status">
            {chosen.length} of {room} chosen
          </p>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => onAdd(chosen)} disabled={chosen.length === 0}>
            Add {chosen.length} model{chosen.length === 1 ? '' : 's'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
