import type { DocumentTemplate, EffectiveDocumentTemplateBundle } from '../api/types';

/**
 * WHICH template a generation node actually resolves right now — and, when the
 * answer is "none of yours", exactly why.
 *
 * This mirrors the server's resolution path (`document-template.service.ts`):
 * `findDefaultForTenant` picks the row with `isDefault: true` and NOTHING else,
 * then `isServable` demands a pin AND a PUBLISHED/APPROVED status. A template
 * failing either test is skipped and `resolveForGeneration` FAILS OPEN to the
 * platform SOAP shape.
 *
 * Failing open is right — a live consultation must not die because a template
 * could not be resolved — but it is also silent. Four quite different mistakes
 * (nothing authored, nothing marked default, never published, published but
 * left DRAFT) all present to the clinician as "SOAP came out again". Naming the
 * reason is the whole point of this function: the catalog can then say which
 * one it is, instead of leaving an admin to guess why their discharge summary
 * never appears.
 */

export type EffectiveTemplateReason =
  /** The tenant has authored no templates at all. */
  | 'NO_TEMPLATES'
  /** Templates exist, but none carries `isDefault` — resolution is by that flag alone. */
  | 'NO_DEFAULT'
  /** The default template has never been published, so it has no version to pin. */
  | 'NEVER_PUBLISHED'
  /** The default template IS pinned, but its status keeps it unservable. */
  | 'NOT_SERVABLE_STATUS';

export interface EffectiveTemplate {
  kind: 'SERVING' | 'PLATFORM_FALLBACK';
  /** The tenant's default template, when there is one — even when it is not servable. */
  template: DocumentTemplate | null;
  /** The pinned version being served. Only set when `kind === 'SERVING'`. */
  versionNumber: number | null;
  /** Why the platform fallback applies. Only set when `kind === 'PLATFORM_FALLBACK'`. */
  reason: EffectiveTemplateReason | null;
}

/** Copy of the server's `isServable`: published/approved AND carrying a pin. */
export function isServable(template: DocumentTemplate): boolean {
  return template.pinnedVersionNumber != null && (template.status === 'PUBLISHED' || template.status === 'APPROVED');
}

export function effectiveTemplate(templates: DocumentTemplate[]): EffectiveTemplate {
  if (templates.length === 0) {
    return { kind: 'PLATFORM_FALLBACK', template: null, versionNumber: null, reason: 'NO_TEMPLATES' };
  }

  const preferred = templates.find((template) => template.isDefault) ?? null;
  if (!preferred) {
    return { kind: 'PLATFORM_FALLBACK', template: null, versionNumber: null, reason: 'NO_DEFAULT' };
  }

  if (isServable(preferred)) {
    return { kind: 'SERVING', template: preferred, versionNumber: preferred.pinnedVersionNumber, reason: null };
  }

  // Distinguish "never published" from "published but held back": the first is
  // unfinished work, the second is a governance decision that may well be
  // deliberate. An admin needs to know which one is in front of them.
  const reason: EffectiveTemplateReason = preferred.pinnedVersionNumber == null ? 'NEVER_PUBLISHED' : 'NOT_SERVABLE_STATUS';
  return { kind: 'PLATFORM_FALLBACK', template: preferred, versionNumber: null, reason };
}

/** Plain-language reason a tenant gets the platform shape. Shared by the banner and the save-confirm. */
export const FALLBACK_EXPLANATION: Record<EffectiveTemplateReason, string> = {
  NO_TEMPLATES: 'This tenant has not authored a document template yet.',
  NO_DEFAULT: 'None of this tenant’s templates is marked as the default, so a step that names no template, on an agent that names none, gets the platform shape.',
  NEVER_PUBLISHED: 'The default template has never been published, so it has no version to serve. Publish a shape from its Shape tab.',
  NOT_SERVABLE_STATUS: 'The default template has a published version but its status is DRAFT, so it is not served. Move it to PUBLISHED or APPROVED.',
};

/**
 * What saving a template's `isDefault` / `status` would make generation do, derived with the same rules
 * the server uses (TASK-1080 F30). Making a template the default un-defaults the others.
 */
export function predictEffective(
  all: DocumentTemplate[],
  template: DocumentTemplate,
  edits: Pick<DocumentTemplate, 'isDefault' | 'status'>,
): EffectiveTemplate {
  const others = all.filter((row) => row.id !== template.id).map((row) => (edits.isDefault ? { ...row, isDefault: false } : row));
  return effectiveTemplate([...others, { ...template, ...edits }]);
}

/** One sentence: what a generation node that names no template produces. */
export function describeEffective(effective: EffectiveTemplate): string {
  if (effective.kind === 'SERVING' && effective.template) {
    return `generation nodes that name no template will produce “${effective.template.name}” from its pinned v${effective.versionNumber}`;
  }
  return `generation nodes that name no template will fall back to the platform SOAP Note shape${effective.reason ? ` (${FALLBACK_EXPLANATION[effective.reason]})` : ''}`;
}

export interface ReconciledEffective {
  effective: EffectiveTemplate;
  /** The console's derivation disagreed with the server's answer. */
  mismatch: boolean;
  /** The server could not be asked; the banner is the console's estimate. */
  serverUnavailable: boolean;
}

/**
 * Prefer the SERVER's answer (`GET tenants/me/document-template`) over the console's derivation (TASK-1080
 * F31). While it loads the estimate is shown without a warning; if it fails the estimate stands and says so;
 * if the two disagree the server wins and the banner warns.
 */
export function reconcileEffective(
  templates: DocumentTemplate[],
  server: { data?: EffectiveDocumentTemplateBundle; isError: boolean },
): ReconciledEffective {
  const client = effectiveTemplate(templates);
  if (server.isError) return { effective: client, mismatch: false, serverUnavailable: true };
  const bundle = server.data;
  if (!bundle) return { effective: client, mismatch: false, serverUnavailable: false };

  if (bundle.templateId) {
    const known = templates.find((row) => row.id === bundle.templateId);
    const template: DocumentTemplate = known ?? {
      id: bundle.templateId,
      tenantId: '',
      slug: bundle.slug ?? '',
      name: bundle.name ?? bundle.slug ?? 'Document template',
      description: null,
      status: 'PUBLISHED',
      pinnedVersionNumber: bundle.versionNumber,
      isDefault: true,
      sourceTemplateSlug: null,
      templateLocked: false,
      version: 0,
      createdAt: '',
      updatedAt: '',
    };
    const effective: EffectiveTemplate = { kind: 'SERVING', template, versionNumber: bundle.versionNumber, reason: null };
    const mismatch = client.kind !== 'SERVING' || client.template?.id !== bundle.templateId || client.versionNumber !== bundle.versionNumber;
    return { effective, mismatch, serverUnavailable: false };
  }

  const effective: EffectiveTemplate =
    client.kind === 'PLATFORM_FALLBACK' ? client : { kind: 'PLATFORM_FALLBACK', template: client.template, versionNumber: null, reason: null };
  return { effective, mismatch: client.kind === 'SERVING', serverUnavailable: false };
}

/**
 * TASK-1102 (AC-2) — the tenant default is ONE step of a longer chain, not the whole answer. The banner states
 * the rest so an admin who sees “SOAP” (or this default) knows what else could have won.
 */
export const TIER_CHAIN_NOTE = {
  serving:
    'This is the tenant default, the last template step before the built-in SOAP note. It is used only when nothing nearer applies, and these are tried first: the clinician’s choice for the consultation, a doctor binding, a department binding, the department workflow’s own template, a tenant binding, then the tenant workflow’s own template. Bindings are set in the Assignments tab.',
  fallback:
    'The platform shape is the last step of the chain and applies only when no binding, workflow template or tenant default applies. A doctor, department or tenant binding (Assignments tab) or a template named by the workflow or its agent is tried before it.',
} as const;
