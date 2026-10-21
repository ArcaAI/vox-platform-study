'use client';

/**
 * TASK-1080 F-09 — the inbound webhook of this workflow lineage: issue / rotate its HMAC secret
 * (`POST admin/workflow-definitions/slug/:slug/webhook-secret`) and the hook URL external systems
 * POST signed deliveries to. The secret is returned ONCE — it is shown here once, in memory only,
 * and gone when the studio closes. Rotating invalidates the previous secret immediately, so it asks.
 */
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { IconKey } from '@tabler/icons-react';
import { Alert, AlertDescription, AlertTitle, Button } from '@arcaai/ui';
import { publicEnv } from '@/config/public-env';
import { GatewayError } from '@/shared/api';
import { ConfirmDialog } from '@/shared/confirm/confirm-dialog';
import { CopyButton } from '@/shared/copy-button';
import { useRotateWebhookSecret, type WebhookSecret } from '../../api/run-actions';

function absoluteHookUrl(hookUrl: string): string {
  try {
    return new URL(hookUrl, publicEnv.apiHost).toString();
  } catch {
    return hookUrl;
  }
}

function rotateProblem(cause: unknown): string {
  if (cause instanceof GatewayError && cause.status === 404) return 'Publish a version first — the webhook belongs to the published workflow.';
  if (cause instanceof GatewayError && cause.status === 403) return 'You are not allowed to manage this workflow’s webhook.';
  return cause instanceof Error && cause.message ? cause.message : 'The webhook secret could not be issued.';
}

export function WebhookSection({ slug, enabled }: { slug: string; enabled: boolean }) {
  const headingId = useId();
  const rotate = useRotateWebhookSecret();
  const [confirming, setConfirming] = useState(false);
  const [issued, setIssued] = useState<WebhookSecret | null>(null);

  async function confirmRotate() {
    try {
      const result = await rotate.mutateAsync(slug);
      setIssued(result);
      setConfirming(false);
      toast.success('Webhook secret issued — copy it now.');
    } catch (cause) {
      setConfirming(false);
      toast.error(rotateProblem(cause));
    }
  }

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2 rounded-md border p-3">
      <h3 id={headingId} className="flex items-center gap-1.5 text-sm font-semibold">
        <IconKey aria-hidden className="size-4" />
        Webhook
      </h3>
      {!enabled ? (
        <p className="text-muted-foreground text-sm">Webhook deliveries are turned off for this workflow. Enable the webhook connection in Settings to accept them.</p>
      ) : (
        <>
          <p className="text-muted-foreground text-sm">
            External systems start <code className="font-mono">{slug}</code> by POSTing a delivery signed with the webhook secret. Issuing a secret gives
            you the hook URL; rotating it replaces the previous secret immediately.
          </p>
          <div>
            <Button type="button" size="sm" variant="outline" onClick={() => setConfirming(true)} disabled={rotate.isPending}>
              Issue or rotate secret…
            </Button>
          </div>
          {issued ? (
            <Alert role="status">
              <AlertTitle>Store this secret now — it is not shown again</AlertTitle>
              <AlertDescription>
                <dl className="grid grid-cols-[max-content_1fr_auto] items-center gap-x-3 gap-y-1">
                  <dt className="text-muted-foreground text-xs">Secret</dt>
                  <dd className="min-w-0 font-mono text-xs break-all">{issued.secret}</dd>
                  <dd>
                    <CopyButton value={issued.secret} label="Copy the webhook secret" />
                  </dd>
                  <dt className="text-muted-foreground text-xs">Hook URL</dt>
                  <dd className="min-w-0 font-mono text-xs break-all">{absoluteHookUrl(issued.hookUrl)}</dd>
                  <dd>
                    <CopyButton value={absoluteHookUrl(issued.hookUrl)} label="Copy the hook URL" />
                  </dd>
                </dl>
              </AlertDescription>
            </Alert>
          ) : null}
        </>
      )}
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Rotate the webhook secret?"
        description={`If ${slug} already has a secret, it stops working immediately: every system signing with it is refused until it is given the new one.`}
        confirmLabel="Rotate secret"
        destructive
        isPending={rotate.isPending}
        onConfirm={confirmRotate}
      />
    </section>
  );
}
