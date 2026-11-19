import { ConflictException } from '@nestjs/common';
import type { ClsService } from 'nestjs-cls';
import { RunPrincipalAccessService } from '../workflow-run/run-principal-access';
/**
 * TASK-1182 Phase C — the port a trigger site uses to hand a version cascade to the queue (P-21).
 *
 * Trigger sites (prompt approval, agent publish-with-activate, agent activate) call `enqueue` AFTER
 * their own write has committed. It NEVER throws: a failed enqueue must not fail the approval or the
 * activation, so the outcome is returned and the caller reports it as `cascade: { queued: false }`.
 */

/** The approval's own eval verdict (OD-8): the cascade reuses it instead of running a second eval. */
export interface VersionCascadeVerdict {
  mode: string;
  evaluated: boolean;
  passed: boolean;
}

/**
 * TASK-1182 OD-12 — WHO approved or activated: the credential, as `RunPrincipalAccessService`
 * names it (the human for a JWT, the key for an API key, the account for a service account). The
 * worker re-resolves its permissions from this id; the job carries no permission list.
 */
export interface VersionCascadeActor {
  type: 'user' | 'apiKey' | 'serviceAccount';
  id: string;
}

/**
 * OD-12 — the credential of the CURRENT request, the way a run records who started it: the API key
 * or service account when one authenticated the request, else the human. `null` when there is none.
 */
export function currentVersionCascadeActor(cls: ClsService<any>): VersionCascadeActor | null {
  return new RunPrincipalAccessService(cls).currentPrincipal();
}

export type VersionCascadeTrigger =
  | {
      kind: 'prompt-approved';
      tenantId: string;
      templateId: string;
      versionNumber: number;
      /** The approving user (P-19); new versions are attributed to them. */
      triggeredBy: string | null;
      /** OD-12 — the credential that approved; `null` ⇒ nothing moves (fail closed). */
      actor: VersionCascadeActor | null;
      verdict: VersionCascadeVerdict | null;
    }
  | {
      kind: 'agent-activated';
      tenantId: string;
      slug: string;
      versionNumber: number;
      /**
       * The activated row's `_version` after the activation write. A rollback to v3, forward to v5
       * and back to v3 again are three activations; this keeps their keys apart.
       */
      activationRevision: number;
      triggeredBy: string | null;
      /** OD-12 — the credential that activated; `null` ⇒ nothing moves (fail closed). */
      actor: VersionCascadeActor | null;
    };

export interface IVersionCascadeEnqueueResult {
  queued: boolean;
  jobId?: string;
}

export interface IVersionCascadeQueue {
  enqueue(trigger: VersionCascadeTrigger): Promise<IVersionCascadeEnqueueResult>;
}

export const IVersionCascadeQueue = Symbol('IVersionCascadeQueue');

/**
 * P-13a — the trigger's idempotency key, also the BullMQ `jobId`. BullMQ refuses a custom id
 * containing `:` (it delimits its own Redis keys), hence `__`.
 */
export function versionCascadeKey(trigger: VersionCascadeTrigger): string {
  return trigger.kind === 'prompt-approved'
    ? `prompt__${trigger.tenantId}__${trigger.templateId}__v${trigger.versionNumber}`
    : `agent__${trigger.tenantId}__${trigger.slug}__v${trigger.versionNumber}__r${trigger.activationRevision}`;
}

/** P-18 — what a cascade-created version records on `_metadata.versionCascade` (plus `at`). */
export interface VersionCascadeProvenance {
  /** The trigger key (`versionCascadeKey`); a version carrying it is never created twice (P-13b). */
  key: string;
  cause: 'prompt-approved' | 'agent-activated';
  /** The approved prompt (cause `prompt-approved`). */
  templateId?: string;
  /** The approved prompt version, or the activated agent version. */
  versionNumber: number;
  /** The activated agent slug (cause `agent-activated`). */
  slug?: string;
  triggeredBy: string | null;
  jobId: string;
}

export const VERSION_CASCADE_METADATA_KEY = 'versionCascade';

/** The trigger key a version was created by, or `null` for a hand-made version. */
export function versionCascadeKeyOf(metaData: unknown): string | null {
  const record = typeof metaData === 'object' && metaData !== null ? (metaData as Record<string, unknown>)[VERSION_CASCADE_METADATA_KEY] : undefined;
  const key = typeof record === 'object' && record !== null ? (record as Record<string, unknown>).key : undefined;
  return typeof key === 'string' ? key : null;
}

/** `_metadata` with the provenance written in, the rest kept. */
export function withVersionCascadeProvenance(metaData: unknown, provenance: VersionCascadeProvenance, at: Date): Record<string, unknown> {
  const base = typeof metaData === 'object' && metaData !== null && !Array.isArray(metaData) ? (metaData as Record<string, unknown>) : {};
  return { ...base, [VERSION_CASCADE_METADATA_KEY]: { ...provenance, at: at.toISOString() } };
}

/** What a cascade move of ONE lineage came to (C4/C5). */
export type VersionCascadeMoveOutcome =
  | { outcome: 'moved' | 'held'; id: string; versionNumber: number }
  /**
   * A version carrying this trigger key already exists (a retry, P-13b). `active` says whether it is
   * the lineage's ACTIVE version, so a retried job still moves what follows it (review C1).
   */
  | { outcome: 'noop'; id: string; versionNumber: number; active?: boolean }
  /** The active version is no longer the base the move was built on (P-13c); nothing was written. */
  | { outcome: 'base-moved' };

export const VERSION_CASCADE_BASE_MOVED = 'VERSION_CASCADE_BASE_MOVED';

/** P-13c — the refusal a cascade publish raises when its base is no longer the active version. */
export function versionCascadeBaseMoved(slug: string): ConflictException {
  return new ConflictException({
    message: `Another version of '${slug}' became active while the version cascade was building on the previous one.`,
    code: VERSION_CASCADE_BASE_MOVED,
  });
}

export function isVersionCascadeBaseMoved(error: unknown): boolean {
  return error instanceof ConflictException && (error.getResponse() as { code?: string })?.code === VERSION_CASCADE_BASE_MOVED;
}

/** The internal option a cascade passes to the normal publish paths (never sent over HTTP). */
export interface VersionCascadeWriteOptions {
  cascade?: VersionCascadeProvenance;
  /**
   * P-13c — the version the cascade built on and its `_version`. With an activating publish, the base
   * is demoted by compare-and-set inside the activation's transaction; a moved base refuses
   * (`VERSION_CASCADE_BASE_MOVED`) and nothing is written.
   */
  expectedBase?: { id: string; version: number };
}

/** P-18 — the `data.cascade` tag a cascade write adds to its ordinary sys-event. */
export function cascadeEventTag(options: VersionCascadeWriteOptions): { cascade?: { key: string; cause: VersionCascadeProvenance['cause'] } } {
  return options.cascade ? { cascade: { key: options.cascade.key, cause: options.cascade.cause } } : {};
}
