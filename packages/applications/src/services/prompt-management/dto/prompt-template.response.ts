import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { VersionCascadeOutcomeResponse } from '../../version-cascade/dto/version-cascade-outcome.response';
import { ResourceStatusType } from '@arcaai/domains';
import { PromptVariableDeclarationDto } from './prompt-variable-declaration.dto';

/** TASK-1131 AC-12 — one blocking finding an override lifted (codes and digests, never text). */
export class PromptScreeningOverrideFindingResponse {
  @ApiProperty({ description: 'The refusal code that was overridden.', example: 'PROMPT_SCREENING_UNSAFE' })
  code!: string;

  @ApiPropertyOptional({ description: 'The guardrail check behind the refusal.', example: 'medical_scope' })
  check?: string;

  @ApiProperty({ description: 'sha256 of the refused piece.' })
  digest!: string;

  @ApiPropertyOptional({ description: 'Off-scope region keys (digest prefixes, never text).', type: [String] })
  regions?: string[];
}

/** TASK-1131 AC-12 — the audited override behind the version this template serves. */
export class PromptScreeningOverrideResponse {
  @ApiProperty({ description: 'User id of the super admin who overrode the refusal.' })
  overriddenBy!: string;

  @ApiProperty({ description: 'When the override was recorded (ISO 8601).' })
  overriddenAt!: string;

  @ApiProperty({ description: 'The reason given for the override.' })
  reason!: string;

  @ApiProperty({ description: 'The PromptVersion number approved under the override.', example: 3 })
  versionNumber!: number;

  @ApiProperty({ description: 'sha256 of each rendered body variant that was approved.', type: [String] })
  bodyDigests!: string[];

  @ApiProperty({ description: 'The blocking findings that were overridden.', type: [PromptScreeningOverrideFindingResponse] })
  findings!: PromptScreeningOverrideFindingResponse[];

  @ApiPropertyOptional({ description: 'Windows the medical-scope judge read, when known.' })
  windows?: number;

  @ApiPropertyOptional({ description: 'Windows judged off scope, when known.' })
  offScopeWindows?: number;
}

/** TASK-1131 AC-B1 — a screening advisory on a passing approve: a code and a fixed reason, never prompt text. */
export class PromptScreeningAdvisoryResponse {
  @ApiProperty({ description: 'The advisory finding code.', example: 'PROMPT_INJECTION_ADVISORY' })
  code!: string;

  @ApiProperty({ description: 'Why it was raised. Names the check, never the screened text.' })
  reason!: string;
}

export class PromptTemplateResponse {
  @ApiProperty({ description: 'Template ID' })
  id: string;

  /**
   * The OWNING tenant. Load-bearing for the console: the approval gate is a
   * SPLIT gate (`assertCanApprove`) — a SYSTEM/library row is SUPER_ADMIN-only
   * while a tenant-owned row devolves to `manage:PromptTemplate` — and a client
   * that cannot tell the two apart has to hide approval from every tenant admin.
   */
  @ApiPropertyOptional({ description: 'Owning tenant id. The SYSTEM tenant marks a platform/library template.' })
  tenantId?: string;

  @ApiProperty({ description: 'Template name' })
  name: string;

  @ApiPropertyOptional({ description: 'Template description' })
  description?: string;

  /** TASK-1131 AC-B1 — only on the approve that raised them, one per code. They did not hold the approval. */
  @ApiPropertyOptional({ description: 'Screening advisories raised by this approve, one per code. Present only on the approve response.', type: [PromptScreeningAdvisoryResponse] })
  screeningAdvisories?: PromptScreeningAdvisoryResponse[];

  /** TASK-1182 Phase C (P-21) — only on an approve that pinned a new version in a customer tenant. */
  @ApiPropertyOptional({
    description:
      'Version cascade outcome: present only on an approve that pinned a new version in a customer tenant. Agents bound `latest-approved` move to it.',
    type: VersionCascadeOutcomeResponse,
  })
  cascade?: VersionCascadeOutcomeResponse;

  @ApiProperty({ description: 'Prompt content text' })
  content: string;

  @ApiProperty({ description: 'Template category' })
  category: string;

  // Surface the template scope so the doctor "My
  // Prompts" UI can distinguish the caller's OWN editable personal prompts
  // (`USER_PERSONAL`) from the read-only tenant/department defaults in the
  // `listAvailableForCaller` result. Additive; admin surfaces ignore it.
  @ApiPropertyOptional({ description: 'Template scope (e.g. USER_PERSONAL, DEPARTMENT_DEFAULT, TENANT_DEFAULT)' })
  scope?: string;

  // Real Draft/Published/Approved lifecycle column (was previously
  // dropped server-side; the admin status filter is now server-side).
  //
  // `APPROVED` was missing from the declared union even though the enum, the
  // list filter and the approve route all produce it — an approved row was
  // already outside this contract. Widened rather than worked around.
  @ApiProperty({ description: 'Publication status', enum: ['DRAFT', 'PUBLISHED', 'APPROVED'], default: 'DRAFT' })
  status: 'DRAFT' | 'PUBLISHED' | 'APPROVED';

  @ApiPropertyOptional({ description: 'Template variable definitions (raw, as stored)' })
  variables?: Record<string, unknown>;

  /**
   * Server-truncated (400 chars) copy of `content` (TASK-890 §3.6) — the
   * picker/list projection so a row list never has to ship every template's
   * full (up to 50,000-char) body just to render a preview. The full `content`
   * field above stays populated on `GET :id`.
   */
  @ApiPropertyOptional({ description: 'Server-truncated (400 chars) preview of `content`, for list/picker surfaces' })
  contentPreview?: string;

  /** Typed variable declarations, parsed from `variables` (§3.6). Always an array, empty when none are declared. */
  @ApiProperty({ description: 'Typed prompt-variable declarations', type: [PromptVariableDeclarationDto] })
  declaredVariables: PromptVariableDeclarationDto[];

  @ApiProperty({ description: 'Current version number' })
  currentVersionNumber: number;

  /**
   * The `PromptVersion` snapshot pinned at the last approval — `null` when the
   * template has never been approved.
   *
   * Load-bearing for admin surfaces: `PromptResolutionService` serves THIS
   * snapshot to clinical flows, never the mutable `content` column. So when
   * `approvedVersionNumber < currentVersionNumber` the template is being edited
   * ahead of what is actually running, and an admin can only see that if the
   * field is exposed. It previously was not, which made the pinned-vs-current
   * distinction invisible in the console.
   */
  @ApiPropertyOptional({
    description: 'PromptVersion number pinned at the last approval — what resolution actually serves. Null = never approved.',
    example: 3,
    nullable: true,
  })
  approvedVersionNumber?: number | null;

  /**
   * TASK-1131 AC-12 — present only while the version being served was approved over a medical-scope
   * refusal. A later approval of other text pins another version, and this goes away.
   */
  @ApiPropertyOptional({
    description: 'The audited override behind the served version. Absent when the served version passed screening.',
    type: PromptScreeningOverrideResponse,
  })
  screeningOverride?: PromptScreeningOverrideResponse;

  /**
   * TASK-890 §3.4 — REFERENCE-SET provenance, the prompt counterpart of
   * `AgentResponse.sourceAgentId`. `sourceTemplateId` names the SYSTEM row this
   * one was CLONED from when the tenant was provisioned (null = hand-written by
   * the tenant); `templateLocked` means the tenant may not edit it, so a console
   * that cannot see either field cannot explain why an edit is refused, or which
   * rows a re-sync would replace.
   */
  @ApiPropertyOptional({
    description: 'The SYSTEM reference row this template was cloned from at provisioning. Null = the tenant authored it.',
    nullable: true,
  })
  sourceTemplateId?: string | null;

  @ApiPropertyOptional({ description: 'The clone is platform-managed: the tenant may not edit it.', default: false })
  templateLocked?: boolean;

  @ApiPropertyOptional({ description: 'Department ID' })
  departmentId?: string;

  @ApiPropertyOptional({ description: 'Tags', type: [String] })
  tags?: string[];

  @ApiProperty({ description: 'Creation timestamp' })
  createdAt: string;

  @ApiProperty({ description: 'Last update timestamp' })
  updatedAt: string;

  @ApiPropertyOptional({ description: 'Resource status', enum: ['ENABLED', 'DISABLED'] })
  resourceStatus?: ResourceStatusType;

  // The Agent Jobs surface shows each agent's last prompt-test
  // outcome. Score + timestamp only; `lastTestOutput` is vault-encrypted and
  // deliberately NOT exposed on list/detail responses (the test route returns
  // the fresh output directly).
  @ApiPropertyOptional({ description: 'Score (0-100) of the most recent prompt test run', example: 87 })
  lastTestScore?: number;

  @ApiPropertyOptional({ description: 'Timestamp of the most recent prompt test run' })
  lastTestAt?: string;

  /**
   * Row `_version` for optimistic concurrency control. Clients echo this back via
   * `If-Match: "<version>"` (or `expectedVersion` in the body for
   * service-to-service callers) on the next PATCH. The server's
   * compare-and-set (`promptTemplateRepository.updateWithVersion`)
   * fails with `412 Precondition Failed` if `_version` has drifted
   * under the client between read and write.
   *
   * **Distinct from `currentVersionNumber`**: that field is the
   * human-meaningful counter that increments per content edit and
   * drives the `PromptVersion` history sibling table. `version`
   * here is the database-owned OCC token.
   *
   * The `ETagInterceptor` (Phase D.1) also stamps `ETag: "<version>"`
   * on the response so SDK clients can use the canonical RFC 7232
   * `If-Match` mechanism without parsing the body.
   */
  @ApiProperty({
    description:
      'Row version for optimistic concurrency control (NOT the PromptVersion counter). Echo back as `If-Match: "<version>"` or `expectedVersion` on PATCH.',
    example: 7,
  })
  version!: number;
}
