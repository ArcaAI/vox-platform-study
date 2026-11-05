'use client';

/**
 * What generation actually produces for this tenant RIGHT NOW.
 *
 * This banner exists because `resolveForGeneration` fails OPEN: when no
 * template resolves, a live consultation keeps working and quietly produces the
 * platform SOAP shape. That is the right runtime behaviour and the wrong thing
 * to leave invisible in an authoring screen — an admin who publishes a
 * discharge summary but forgets to mark it default, or leaves it on DRAFT, gets
 * no error anywhere; they just keep getting SOAP notes and no explanation.
 *
 * So the fallback is reported as an ordinary, named state (`Alert` default
 * variant, not `destructive`) with the reason spelled out and the fix stated —
 * never as an error, because an unconfigured tenant has done nothing wrong.
 *
 * That framing has to hold for a screen reader too, which is why both branches
 * override the primitive's `role`. `Alert` hardcodes `role="alert"` — an
 * ASSERTIVE live region, which interrupts whatever the user is reading the
 * moment it mounts. Correct for the publish rejections elsewhere in this
 * feature (an error, caused by an action the user just took); wrong here, where
 * the banner is a standing description of current state rendered on every
 * visit. `role="status"` is the polite equivalent (WCAG 4.1.3), and it is what
 * keeps the assistive-technology reading of this banner consistent with its
 * visual one: information, not an alarm.
 */

import { IconCircleCheck, IconInfoCircle } from '@tabler/icons-react';
import { Alert, AlertDescription, AlertTitle } from '@arcaai/ui/components/shadcn/alert';
import { PLATFORM_FALLBACK_SECTION_TITLES } from '../api/types';
import { FALLBACK_EXPLANATION, TIER_CHAIN_NOTE, type EffectiveTemplate } from '../lib/effective-template';

/** Notes about HOW SURE the banner is — kept inside the one status region so a screen reader hears one message. */
function ConfidenceNotes({ mismatch, serverUnavailable }: { mismatch?: boolean; serverUnavailable?: boolean }) {
  if (mismatch) {
    return (
      <p className="text-warning-strong">
        Warning: the console&apos;s own reading of this catalog differs from what the server resolves. This banner shows the server&apos;s answer.
      </p>
    );
  }
  if (serverUnavailable) {
    return <p className="text-muted-foreground">Could not confirm this with the server, so it is the console&apos;s best reading of the catalog.</p>;
  }
  return null;
}

export function EffectiveTemplateBanner({
  effective,
  mismatch,
  serverUnavailable,
}: {
  effective: EffectiveTemplate;
  mismatch?: boolean;
  serverUnavailable?: boolean;
}) {
  if (effective.kind === 'SERVING' && effective.template) {
    return (
      <Alert role="status">
        <IconCircleCheck aria-hidden />
        <AlertTitle>
          Generating “{effective.template.name}” (v{effective.versionNumber})
        </AlertTitle>
        <AlertDescription>
          <p>A step that names no template, on an agent that names none, resolves this one, from the pinned version — never simply the latest published one.</p>
          <p>{TIER_CHAIN_NOTE.serving}</p>
          <ConfidenceNotes mismatch={mismatch} serverUnavailable={serverUnavailable} />
        </AlertDescription>
      </Alert>
    );
  }

  // TASK-1157 AC-10 — with templates authored, a workflow or an agent may still name one, so only
  // a tenant with no templates at all can be said to generate the platform shape.
  const noTemplates = effective.reason === 'NO_TEMPLATES';
  return (
    <Alert role="status">
      <IconInfoCircle aria-hidden />
      <AlertTitle>{noTemplates ? 'Generating the platform SOAP Note shape' : 'No tenant default is being served'}</AlertTitle>
      <AlertDescription>
        <p>{effective.reason ? FALLBACK_EXPLANATION[effective.reason] : 'The server did not resolve a servable template for this tenant.'}</p>
        {noTemplates ? (
          <p>
            Generation never fails for want of a template — it falls back to the platform shape ({PLATFORM_FALLBACK_SECTION_TITLES.join(', ')}), so
            consultations keep working. Nothing is broken; this is what is being produced today.
          </p>
        ) : (
          <p>
            Workflow steps and agents that name a template still use it. Anything that names none falls back to the platform shape (
            {PLATFORM_FALLBACK_SECTION_TITLES.join(', ')}), so consultations keep working.
          </p>
        )}
        <p>{TIER_CHAIN_NOTE.fallback}</p>
        <ConfidenceNotes mismatch={mismatch} serverUnavailable={serverUnavailable} />
      </AlertDescription>
    </Alert>
  );
}
