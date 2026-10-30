import { ContextItemRepository, ContextItemType, DnaWritingStyleReportRepository } from '@arcaai/domains';
import type { DnaHouseStyleRepository } from '@arcaai/domains';
import type { ConfigResolver } from '../../config-resolver';
import type { SecretsService } from '../../baseServices/_meta/secrets';
import { validateRedactionRuleSet } from '../../dna-writing-style/redaction-rules';
import { decryptHouseStyleFields } from '../../dna-house-style/dna-house-style.encryption';
import type { IWritingStyleResolutionService, ResolvedWritingStyle, WritingStyleGates } from '../../personalization/contracts';
import { personalizationSubjectOf, type PersonalizationSubjectRow } from '../../document-template/resolution/personalization-subject';
import { contextItemDecryptor } from '../context/client-clinical-context';

/**
 * What a note-generation START carries besides the plan, rebuilt from the consultation row — the
 * same two reads `ConsultationEventHandler` makes for the first note, so a re-finalised note is
 * redacted and contextualised exactly like the first one.
 */

/** What the AC-9 chain needs. Every dependency is optional so positional fixtures keep compiling. */
export interface WritingStyleChainDeps {
  configResolver?: Pick<ConfigResolver, 'resolveEffectiveDnaStyleEnabled' | 'resolveEffectiveDnaRedactionEnabled'>;
  writingStyles?: Pick<IWritingStyleResolutionService, 'resolveWritingStyle'>;
  dnaReportRepository?: DnaWritingStyleReportRepository;
  houseStyleRepository?: Pick<DnaHouseStyleRepository, 'findByIdOrNull'>;
  secretsService?: SecretsService;
}

/** The chain's answer for one consultation: the profile, and THAT profile's rules as rule objects. */
export interface ChainWritingStyle {
  /** Style text / rules text and provenance. Never log the texts. */
  style: ResolvedWritingStyle;
  /**
   * The resolved profile's redaction rules as the `{ id, type, match, pattern, … }` objects the
   * harness's deterministic pass takes; `[]` unless the redaction gate is on and the profile has
   * valid rules.
   */
  redactionRules: Record<string, unknown>[];
}

const GATES_OFF: WritingStyleGates = Object.freeze({ styleOn: false, redactionOn: false });

/**
 * The two OD-13 gates (`ConfigResolver`) for one consultation subject. Each fails CLOSED on its own:
 * a gate that throws is off for that half only. Unwired ⇒ `unwired` (off unless the caller states
 * otherwise).
 */
export async function writingStyleGatesOf(
  configResolver: WritingStyleChainDeps['configResolver'],
  ctx: { tenantId: string; departmentId: string | null; doctorId: string | null },
  unwired: WritingStyleGates = GATES_OFF,
): Promise<WritingStyleGates> {
  if (!configResolver) return { ...unwired };
  // Async wrappers, so a synchronous throw is a rejected gate too (off for its half only).
  const [style, redaction] = await Promise.allSettled([
    (async () => configResolver.resolveEffectiveDnaStyleEnabled(ctx))(),
    (async () => configResolver.resolveEffectiveDnaRedactionEnabled(ctx))(),
  ]);
  return {
    styleOn: style.status === 'fulfilled' && style.value.effective === true,
    redactionOn: redaction.status === 'fulfilled' && redaction.value.effective === true,
  };
}

/**
 * TASK-1102 W4 (A1, AC-9) — the consultation's writing style from the tier chain, behind both gates,
 * with the RESOLVED profile's structured rules. The same subject and gates the async harness path
 * uses, so the prompt's style/rules and the deterministic redaction pass always come from ONE
 * profile. `null` when the resolver is unwired (the caller keeps its pre-1102 path). Never throws:
 * the resolver's floor is `none`, and an unreadable/foreign/malformed rule set yields `[]`.
 */
export async function resolveWritingStyleThroughChain(
  deps: WritingStyleChainDeps,
  consultation: PersonalizationSubjectRow,
  options: { unwiredGates?: WritingStyleGates } = {},
): Promise<ChainWritingStyle | null> {
  if (!deps.writingStyles) return null;
  const subject = personalizationSubjectOf(consultation);
  const gates = await writingStyleGatesOf(
    deps.configResolver,
    { tenantId: subject.tenantId, departmentId: subject.departmentId, doctorId: subject.doctorId },
    options.unwiredGates,
  );
  const style = await deps.writingStyles.resolveWritingStyle(subject, gates);
  const redactionRules = style.rulesText ? await loadProfileRules(deps, style, subject.tenantId) : [];
  return { style, redactionRules };
}

/** The doctor-report id that SHAPED the note (`SummaryMeta.dnaWritingStyleId`), or undefined. */
export function dnaStyleReportIdOf(style: ResolvedWritingStyle | null | undefined): string | undefined {
  if (!style?.styleText || style.profileKind !== 'doctor' || !style.profileId) return undefined;
  return style.profileId;
}

/** The resolved profile's rules, read by its id from its own table. FAIL-SAFE: `[]`. */
async function loadProfileRules(deps: WritingStyleChainDeps, style: ResolvedWritingStyle, tenantId: string): Promise<Record<string, unknown>[]> {
  if (!style.profileId) return [];
  try {
    let redactionRules: unknown = null;
    if (style.profileKind === 'doctor' && deps.dnaReportRepository) {
      const report = await deps.dnaReportRepository.findByIdOrNull(style.profileId);
      if (!report || report.tenantId !== tenantId) return [];
      redactionRules = deps.secretsService
        ? (await deps.dnaReportRepository.decryptFieldsFromEntity(report, deps.secretsService)).redactionRules
        : (report.redactionRules ?? null);
    } else if (style.profileKind === 'house' && deps.houseStyleRepository) {
      const row = await deps.houseStyleRepository.findByIdOrNull(style.profileId);
      if (!row || row.tenantId !== tenantId) return [];
      redactionRules = deps.secretsService ? (await decryptHouseStyleFields(row, deps.secretsService)).redactionRules : (row.redactionRules ?? null);
    }
    if (!redactionRules) return [];
    return validateRedactionRuleSet(redactionRules).rules as unknown as Record<string, unknown>[];
  } catch {
    // swallow-ok: fail-safe by design — no rules makes `apply_redaction` a no-op; nothing of the
    // profile is logged.
    return [];
  }
}

/**
 * The DNA redaction rules for a harness-doc start.
 *
 * TASK-1102 W4 (A1) — through the AC-9 tier chain when the resolver is wired: the rules of the SAME
 * profile the prompt's style and rules come from (doctor + department → doctor general → department
 * house style → tenant house style), behind both OD-13 gates — the redaction gate decides whether
 * rules apply (also when the doctor opted out of style, OD-13 S4).
 *
 * Unwired resolver ⇒ the pre-1102 path, unchanged: the tenant gate (an active `agent.dna_redaction`
 * node) AND the doctor's opt-in, then the doctor's latest report's decrypted rules.
 *
 * FAIL-SAFE: any gate/lookup/decrypt/validation failure — or an unwired dependency — yields `[]`,
 * which makes the workflow's `apply_redaction` a no-op; a start is never blocked by it.
 */
export async function resolveHarnessRedactionRules(
  deps: Omit<WritingStyleChainDeps, 'configResolver'> & {
    configResolver?: Pick<ConfigResolver, 'resolveEffectiveDnaRedactionEnabled'> & Partial<Pick<ConfigResolver, 'resolveEffectiveDnaStyleEnabled'>>;
  },
  consultation: PersonalizationSubjectRow,
): Promise<Record<string, unknown>[]> {
  if (deps.writingStyles) {
    try {
      const chain = await resolveWritingStyleThroughChain(deps as WritingStyleChainDeps, consultation);
      return chain?.redactionRules ?? [];
    } catch {
      // swallow-ok: fail-safe by design (see above).
      return [];
    }
  }
  if (!deps.configResolver || !deps.dnaReportRepository || !deps.secretsService) return [];
  try {
    const doctorId = consultation.doctorId ?? null;
    const { effective } = await deps.configResolver.resolveEffectiveDnaRedactionEnabled({
      tenantId: consultation.tenantId,
      departmentId: consultation.departmentId ?? null,
      doctorId,
    });
    if (!effective || !doctorId) return [];
    const report = await deps.dnaReportRepository.findLatestForDoctor(doctorId);
    if (!report) return [];
    const { redactionRules } = await deps.dnaReportRepository.decryptFieldsFromEntity(report, deps.secretsService);
    if (!redactionRules) return [];
    return validateRedactionRuleSet(redactionRules).rules as unknown as Record<string, unknown>[];
  } catch {
    // swallow-ok: fail-safe by design (see above); nothing of the report is logged.
    return [];
  }
}

/**
 * The client's authored context as the `{ [kindKey]: payload }` envelope the governing trigger
 * validates — newest STRUCTURED item per `kindKey`, decrypted. Best-effort: an unreadable item is
 * skipped, and nothing readable means `null` (the run starts without a payload).
 */
export async function rebuildAuthoredContext(
  contextItemRepository: ContextItemRepository,
  secretsService: SecretsService | undefined,
  consultationId: string,
): Promise<Record<string, unknown> | null> {
  try {
    const items = await contextItemRepository.findByType(consultationId, ContextItemType.STRUCTURED);
    const newest = new Map<string, (typeof items)[number]>();
    for (const item of items) {
      if (!item.kindKey) continue;
      const current = newest.get(item.kindKey);
      if (!current || new Date(item.createdAt ?? 0).getTime() >= new Date(current.createdAt ?? 0).getTime()) newest.set(item.kindKey, item);
    }
    if (newest.size === 0) return null;
    const decrypt = contextItemDecryptor(contextItemRepository, secretsService as never);
    const authored: Record<string, unknown> = {};
    for (const [kindKey, item] of newest) {
      try {
        const raw = await decrypt(item);
        const parsed: unknown = raw ? JSON.parse(raw) : null;
        if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) authored[kindKey] = parsed;
      } catch {
        // swallow-ok: an unreadable or non-JSON kind is simply not carried (nothing of it is logged).
      }
    }
    return Object.keys(authored).length > 0 ? authored : null;
  } catch {
    // swallow-ok: the run starts without the authored context, as an open without it would.
    return null;
  }
}
