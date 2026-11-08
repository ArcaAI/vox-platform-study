'use client';

import { useId, useState } from 'react';
import { IconInfoCircle } from '@tabler/icons-react';
import { Button } from '@arcaai/ui/components/shadcn/button';
import { Spinner } from '@arcaai/ui/components/shadcn/spinner';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@arcaai/ui/components/shadcn/tabs';
import { DetailDrawer } from '@/shared/detail/detail-drawer';
import { EmptyState } from '@/shared/state/empty-state';
import type { ModelRegistrationSource } from '@arcaai/types';
import { RegisterCloudPanel, useCloudRegistration } from './register-cloud-panel';
import { RegisterHfPanel, useHfRegistration } from './register-hf-panel';
import { RegisterLocalPanel, useLocalRegistration } from './register-local-panel';
import { RegisterProviderPanel, useProviderRegistration } from './register-provider-panel';

/** The sheet's tabs: the registration sources plus Cloud provider, which posts to `POST admin/ai-models` (BUG-099). */
type RegisterModelTab = ModelRegistrationSource | 'CLOUD' | 'PROVIDER';

export interface RegisterModelSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Which source tab opens first. Default "From a provider". */
  initialTab?: RegisterModelTab;
  /** Bucket-relative path to preselect on the Local tab (the "In bucket, not registered" hand-off). */
  initialLocalPath?: string;
}

/**
 * The ONE way to register a model (TASK-1023): five sources, no hyperparameters. "From a provider"
 * (TASK-1166) comes first: pick a registered provider, pick the models it offers, check the prefilled
 * capabilities and say who can use them. Hugging Face needs a repository id, Local path is picked from the model bucket, MLflow is shown but not
 * available yet, and Cloud provider names a vendor's model (no weights, and keys stay on AI providers).
 * Everything else is derived; overrides sit behind "Advanced" and are only sent when the admin changed them.
 * Mount it with a `key` that changes per open to start from a clean form.
 */
export function RegisterModelSheet({ open, onOpenChange, initialTab = 'PROVIDER', initialLocalPath = '' }: RegisterModelSheetProps) {
  const uid = useId();
  const [tab, setTab] = useState<RegisterModelTab>(initialLocalPath ? 'LOCAL' : initialTab);

  // The sheet is re-mounted per open (see above), so a successful registration only has to close it.
  const provider = useProviderRegistration(open && tab === 'PROVIDER', () => onOpenChange(false));
  const hf = useHfRegistration(open, () => onOpenChange(false));
  const local = useLocalRegistration(open, initialLocalPath, () => onOpenChange(false));
  const cloud = useCloudRegistration(() => onOpenChange(false));
  const close = () => {
    provider.reset();
    hf.reset();
    local.reset();
    cloud.reset();
    onOpenChange(false);
  };

  const pending = provider.isPending || hf.isPending || local.isPending || cloud.isPending;
  const active = tab === 'PROVIDER' ? provider : tab === 'HUGGINGFACE' ? hf : tab === 'LOCAL' ? local : tab === 'CLOUD' ? cloud : null;
  const formId = `${uid}-${tab}`;
  const reasonId = `${uid}-reason`;
  const disabledReason = active?.disabledReason ?? null;

  function handleOpenChange(next: boolean) {
    if (next) return onOpenChange(true);
    if (pending) return;
    close();
  }

  return (
    <Tabs value={tab} onValueChange={(next) => setTab(next as RegisterModelTab)} className="contents">
      <DetailDrawer
        open={open}
        onOpenChange={handleOpenChange}
        closeBlockedReason={pending ? 'Registering the model — wait for it to finish.' : undefined}
        size="md"
        title="Register models"
        meta={<span>Registered models become built-in for the tenants you choose.</span>}
        tabs={
          <TabsList variant="line" className="mt-1">
            <TabsTrigger value="PROVIDER">From a provider</TabsTrigger>
            <TabsTrigger value="HUGGINGFACE">Hugging Face</TabsTrigger>
            <TabsTrigger value="MLFLOW">MLflow</TabsTrigger>
            <TabsTrigger value="LOCAL">Local path</TabsTrigger>
            <TabsTrigger value="CLOUD">Cloud provider</TabsTrigger>
          </TabsList>
        }
        footer={
          <div className="flex w-full flex-col gap-2">
            {disabledReason ? (
              <p id={reasonId} className="text-muted-foreground text-xs">
                {disabledReason}
              </p>
            ) : null}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => handleOpenChange(false)} disabled={pending}>
                Cancel
              </Button>
              {active ? (
                <Button type="submit" form={formId} disabled={pending || disabledReason !== null} aria-describedby={disabledReason ? reasonId : undefined}>
                  {pending ? <Spinner /> : null}
                  {tab === 'HUGGINGFACE'
                    ? 'Register and download'
                    : tab === 'PROVIDER'
                      ? provider.selected.length > 1
                        ? `Register ${provider.selected.length} models`
                        : 'Register model'
                      : 'Register'}
                </Button>
              ) : null}
            </div>
          </div>
        }
      >
        <TabsContent value="PROVIDER">
          <RegisterProviderPanel registration={provider} formId={`${uid}-PROVIDER`} />
        </TabsContent>
        <TabsContent value="HUGGINGFACE">
          <RegisterHfPanel hf={hf} formId={`${uid}-HUGGINGFACE`} />
        </TabsContent>
        <TabsContent value="MLFLOW">
          <EmptyState
            icon={IconInfoCircle}
            title="Not available yet"
            description="Registering from the internal MLflow registry is not available yet."
          />
        </TabsContent>
        <TabsContent value="LOCAL">
          <RegisterLocalPanel local={local} formId={`${uid}-LOCAL`} />
        </TabsContent>
        <TabsContent value="CLOUD">
          <RegisterCloudPanel cloud={cloud} formId={`${uid}-CLOUD`} />
        </TabsContent>
      </DetailDrawer>
    </Tabs>
  );
}
