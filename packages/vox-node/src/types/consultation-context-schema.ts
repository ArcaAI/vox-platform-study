/**
 * The tenant-declared consultation context schema, as served by the CLIENT
 * DISCOVERY route `GET /api/v1/tenants/me/context-schema`
 * (`apps/api/src/modules/consultation-context-schema/consultation-context-schema.controller.ts`).
 *
 * A tenant admin declares the KINDS of context a consultation carries; a client
 * discovers that declaration and builds its workflow from it; the server
 * validates every submitted payload against the PINNED version of it. These
 * types model what arrives on the wire — see
 * `docs/consultation-context-schema-integration-guide.md` for the whole model.
 *
 * ## Why the enum-ish fields are widened with `| string`
 *
 * The declaration is TENANT-AUTHORED and versioned independently of this SDK.
 * A tenant can publish a kind using a vocabulary — or, if the platform ever
 * extends the closed primitive set, a primitive — that a shipped build of this
 * package has never heard of. Narrowing those fields to today's unions would
 * make a client one release behind fail to even PARSE a bundle it could
 * otherwise have handled by ignoring the parts it does not recognise. The same
 * reasoning shapes `@arcaai/vox-codegen`'s local mirror of these types and the
 * browser SDK's permissive client-side validation.
 */

/**
 * The CLOSED set of platform primitives. Tenant vocabulary is free; the
 * substrate it maps onto is not, and publishing a kind with an unknown
 * primitive is rejected at authoring time — which is what keeps a tenant from
 * declaring a kind the consultation loop has no way to process.
 */
export const CONTEXT_PRIMITIVES = ['STREAM_AUDIO', 'TEXT', 'DOCUMENT', 'IMAGE', 'STRUCTURED'] as const;

/** One of {@link CONTEXT_PRIMITIVES}. */
export type ContextPrimitive = (typeof CONTEXT_PRIMITIVES)[number];

/** Informational deprecation block on a kind. Never enforced — a deprecated kind is still accepted. */
export interface ContextKindDeprecation {
  /** ISO date (`YYYY-MM-DD`) the kind was deprecated. */
  since: string;
  /** ISO date after which clients should have migrated. Open-ended when absent. */
  migrateBy?: string;
  /** Free-text guidance for a client reading the bundle. */
  message?: string;
  [key: string]: unknown;
}

/**
 * One `definition.kinds[]` entry — a tenant-invented context kind, mapped onto
 * exactly one platform primitive.
 */
export interface ContextKindDeclaration {
  /** Matches `^[a-z0-9_]{2,48}$`. This is what a write sends as `AddContextRequest.kindKey`. */
  key: string;
  label?: string;
  description?: string;
  /** See {@link ContextPrimitive} — widened for forward compatibility. */
  primitive: ContextPrimitive | string;
  /** `'PHI' | 'NON_PHI'`. */
  phiClass?: string;
  /** `'ONE' | 'MANY'`. */
  cardinality?: string;
  /** `'PRE' | 'DURING' | 'POST' | 'ANY'`. */
  lifecycle?: string;
  /** Any of `'CLIENT' | 'AGENT' | 'SYSTEM'`. */
  producedBy?: string[];
  required?: boolean;
  /**
   * JSON Schema (draft 2020-12 SUBSET — no `if`/`then`/`else`, `oneOf` only
   * with an explicit discriminator). Present for `STRUCTURED` kinds; this is
   * what a submitted `payload` is validated against server-side.
   */
  fields?: Record<string, unknown>;
  constraints?: { mimeTypes?: string[]; maxBytes?: number };
  deprecated?: ContextKindDeprecation;
  /**
   * Marks the ONE property of a `STRUCTURED`, `cardinality: 'ONE'` kind's
   * `fields.properties` that carries the tenant's STAFF IDENTIFIER for the
   * clinician (TASK-950). At most one kind in a definition carries this. When
   * a service-account caller's `open()` sends `context[key][field]`, HOPE
   * resolves it to a tenant user — creating one when none exists — and that
   * user becomes the consultation's clinician. Presence of the VALUE is still
   * governed by the kind/property's own `required` flags, not by this marker.
   *
   * `firstNameField` / `lastNameField` (TASK-1115, optional) name sibling
   * properties carrying the clinician's given and family name. HOPE sets them
   * on a newly provisioned user, and fills an EXISTING user's profile only
   * while both of its name parts are still blank — it never overwrites a name.
   */
  userIdentity?: { field: string; firstNameField?: string; lastNameField?: string };
  /**
   * Marks the ONE property of a `STRUCTURED`, `cardinality: 'ONE'` kind's
   * `fields.properties` that names the DEPARTMENT this consultation belongs
   * to (TASK-951). At most one kind in a definition carries this. HOPE
   * resolves the submitted value against the tenant's own departments — by
   * the unique `code` (the default), or by `name` (case-insensitive; more
   * than one match is ambiguous) — and the result SELECTS the consultation's
   * `departmentId`, exactly as if it had been sent directly on `open()`.
   * This is a mapping declaration only, never an authorization: it says
   * WHERE a value lives, not who may set it.
   */
  department?: { field: string; by: 'code' | 'name' };
  /**
   * Marks the ONE property carrying the VISIT TYPE (`'new-visit'` |
   * `'revisit'`, plus the platform catalogue's own aliases) (TASK-951). The
   * submitted value is matched through that catalogue and recorded on the
   * consultation, where it takes precedence over the
   * `parentConsultationId`-derived signal every downstream reader otherwise
   * falls back to.
   */
  visitType?: { field: string };
  /**
   * Marks the ONE property carrying an EXTERNAL system's own identifier for
   * this encounter (TASK-951) — persisted on the consultation's metadata.
   * It is NOT part of the get-or-create idempotency key, so submitting it
   * never changes which row `open()` returns.
   */
  externalRef?: { field: string };
  /**
   * Marks this kind's array-of-objects payload for MATERIALIZATION as
   * `CASE_NOTE` context items at `open()` — one item per array entry, in
   * addition to the ordinary PRE context item the whole kind already becomes
   * (TASK-951). This is what lets the existing warm-start `findCaseNotes()`
   * read see client-supplied prior notes without a separate write. The only
   * value the platform understands today is `'CASE_NOTE'`.
   */
  materializeAs?: 'CASE_NOTE';
  /**
   * Marks this kind as the STREAM-IDENTITY payload of an STT session
   * `context` (TASK-951) — informational only; nothing in the platform
   * branches on its presence. See
   * `CreateStreamSessionRequest.context` (`stt.ts`) for the mechanism this
   * documents: a client-owned object echoed verbatim on the session and on
   * every transcript segment of it.
   */
  streamContext?: true;
  /**
   * Marks the ONE property of a `STRUCTURED`, `cardinality: 'ONE'` kind's `fields.properties` that
   * carries the patient's DISPLAY name (TASK-1104). When a note notification is written, the value
   * (if the client sent one) is copied into the notification's Vault-encrypted body and surfaces as
   * `patient.displayName` on the inbox item; it never reaches a title or a stream frame. Optional by
   * design: no marker, or no value, means an ids-only notification. A singleton like the other
   * role markers; read when the notification is written, not at `open`, and it authorizes nothing.
   */
  patientDisplay?: { field: string };
  [key: string]: unknown;
}

/** One `definition.outputs[]` entry — something the consultation loop is expected to PRODUCE. */
export interface ContextOutputDeclaration {
  key: string;
  label?: string;
  description?: string;
  primitive: ContextPrimitive | string;
  fields?: Record<string, unknown>;
  [key: string]: unknown;
}

/** The declaration document itself. `schemaVersion` is `'1.0'` — the only value the platform understands. */
export interface ConsultationContextSchemaDefinition {
  schemaVersion: string;
  kinds: ContextKindDeclaration[];
  outputs?: ContextOutputDeclaration[];
  [key: string]: unknown;
}

/**
 * Response body of `GET /api/v1/tenants/me/context-schema` — the RESOLVED,
 * PINNED declaration a client builds against. Mirrors
 * `ConsultationContextSchemaBundleResponse`.
 *
 * **Every field is nullable, and that is a normal state, not an error.** A
 * tenant with no configured schema gets a 200 whose fields are all `null` and
 * whose `etag` is `"none"` — deliberately not a 404, which a client cannot
 * tell apart from a routing mistake. Branch on `schemaId !== null` (or
 * `definition !== null`); never treat the unconfigured bundle as a failure.
 */
export interface ConsultationSchemaBundle {
  schemaId: string | null;
  slug: string | null;
  name: string | null;
  /** The PINNED version number — never simply the latest published one. */
  versionNumber: number | null;
  /**
   * The `ConsultationContextSchemaVersion` id. Thread this into
   * `hope.consultations.addContext(..., { contextSchemaVersionId })` so the
   * write validates against the version you actually read.
   */
  contextSchemaVersionId: string | null;
  /** sha256 over the canonical `definition`. */
  checksum: string | null;
  definition: ConsultationContextSchemaDefinition | null;
  /**
   * Strong RFC 7232 validator over the SERVED representation (schema identity +
   * pinned version + definition bytes) — `"none"` when unconfigured.
   *
   * Deliberately NOT the schema row's `_version`: renaming a schema does not
   * change what is served, so it does not invalidate a cached bundle.
   */
  etag: string;
}
