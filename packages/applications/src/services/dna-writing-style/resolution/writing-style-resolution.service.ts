import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { DataNotFoundException } from '@arcaai/exceptions';
import { DnaHouseStyleRepository, DnaWritingStyleReportRepository, PipelinePolicyScope, ResourceStatusType } from '@arcaai/domains';

import { SecretsService } from '../../baseServices/_meta/secrets';
import { decryptHouseStyleFields } from '../../dna-house-style/dna-house-style.encryption';
import { IWritingStyleResolutionService, walkTiers } from '../../personalization/contracts';
import type { PersonalizationSubject, ResolvedWritingStyle, TierStep, WritingStyleGates } from '../../personalization/contracts';
import { renderDnaRedactionRulesText } from '../redaction-rules-text';
import { validateRedactionRuleSet } from '../redaction-rules';

/** One loaded profile, already decrypted. Never logged. */
interface StyleProfile {
  kind: 'doctor' | 'house';
  id: string;
  styleText: string | null;
  rulesText: string | null;
}

const NONE: ResolvedWritingStyle = Object.freeze({
  resolvedFrom: 'none',
  profileKind: null,
  profileId: null,
  styleText: null,
  rulesText: null,
  rulesOnly: false,
}) as ResolvedWritingStyle;

/**
 * TASK-1102 (AC-8, AC-9, OD-10 c, OD-13) — which writing-style PROFILE supplies a consultation's
 * style text and redaction rules.
 *
 * The two gates are the caller's (`ConfigResolver`: the governing workflow's DNA step + the
 * doctor's `dna:styleEnabled`), and they decide WHETHER anything applies. This decides WHICH
 * profile supplies it, by ownership — the owner is the tier, so there is no binding row:
 *
 *   doctor + effective department → doctor general → department house style → tenant house style → none
 *
 * One profile supplies both texts, so a doctor's style is never paired with a department's rules.
 * A profile that has nothing to offer under the active gates (e.g. no rules while only redaction
 * runs, OD-13 S4) is skipped, like a rotted template binding. Content is tenant-owned (OD-2 a): every
 * read names `subject.tenantId`, and nothing reads SYSTEM. Never throws — the floor is `none`.
 */
@Injectable()
export class WritingStyleResolutionService extends IWritingStyleResolutionService {
  private readonly logger = new Logger(WritingStyleResolutionService.name);

  constructor(
    private readonly reportRepository: DnaWritingStyleReportRepository,
    private readonly houseStyleRepository: DnaHouseStyleRepository,
    @Optional() @Inject(SecretsService) private readonly secretsService?: SecretsService,
  ) {
    super();
  }

  async resolveWritingStyle(subject: PersonalizationSubject, gates: WritingStyleGates): Promise<ResolvedWritingStyle> {
    try {
      const styleOn = gates?.styleOn === true;
      const redactionOn = gates?.redactionOn === true;
      if ((!styleOn && !redactionOn) || !subject?.tenantId) return { ...NONE };

      const accept = (profile: StyleProfile): boolean => (styleOn && !!profile.styleText) || (redactionOn && !!profile.rulesText);
      const steps = this.buildSteps(subject, accept);

      const walked = await walkTiers<StyleProfile | null>(
        steps,
        { tier: 'none', via: 'profile', value: null },
        {
          onSkip: (skip) =>
            this.logger.warn({
              message: 'Writing-style profile skipped',
              consultationId: subject.consultationId,
              tenantId: subject.tenantId,
              step: skip.label,
              reason: skip.reason,
            }),
        },
      );

      const profile = walked.value;
      if (!profile) return { ...NONE };
      return {
        resolvedFrom: walked.tier,
        profileKind: profile.kind,
        profileId: profile.id,
        styleText: styleOn ? profile.styleText : null,
        rulesText: redactionOn ? profile.rulesText : null,
        rulesOnly: !styleOn && redactionOn,
      };
    } catch (error) {
      this.logger.warn({
        message: 'Writing-style resolution failed; applying none',
        consultationId: subject?.consultationId,
        error: error instanceof Error ? error.name : 'UnknownError',
      });
      return { ...NONE };
    }
  }

  private buildSteps(subject: PersonalizationSubject, accept: (profile: StyleProfile) => boolean): TierStep<StyleProfile | null>[] {
    const { tenantId, doctorId, departmentId } = subject;
    const steps: TierStep<StyleProfile | null>[] = [];
    const step = (tier: 'doctor' | 'department' | 'tenant', label: string, load: () => Promise<StyleProfile | null>): void => {
      steps.push({ tier, via: 'profile', matchedKey: null, label, load, accept: (profile) => profile !== null && accept(profile) });
    };

    if (doctorId && departmentId) step('doctor', 'doctor/department', () => this.loadDoctorProfile(tenantId, doctorId, departmentId));
    if (doctorId) step('doctor', 'doctor/general', () => this.loadDoctorProfile(tenantId, doctorId, null));
    if (departmentId) step('department', 'department/house', () => this.loadHouseStyle(tenantId, PipelinePolicyScope.DEPARTMENT, departmentId));
    step('tenant', 'tenant/house', () => this.loadHouseStyle(tenantId, PipelinePolicyScope.TENANT, null));
    return steps;
  }

  /** The doctor's latest live profile for one department (`null` = general), in THIS tenant. */
  private async loadDoctorProfile(tenantId: string, doctorId: string, departmentId: string | null): Promise<StyleProfile | null> {
    let report;
    try {
      report = await this.reportRepository.findFirst({
        filters: { tenantId, doctorId, departmentId, isLatest: true, resourceStatus: ResourceStatusType.ENABLED },
      } as never);
    } catch (error) {
      // `findFirst` throws `DataNotFoundException` for "no row"; anything else is a real failure
      // the walk records as a skipped step.
      if (error instanceof DataNotFoundException) return null;
      throw error;
    }
    if (!report || report.tenantId !== tenantId) return null;

    const plaintext = this.secretsService
      ? await this.reportRepository.decryptFieldsFromEntity(report, this.secretsService)
      : { styleText: report.styleText ?? null, redactionRules: report.redactionRules ?? null };
    return { kind: 'doctor', id: report.id, styleText: normalise(plaintext.styleText), rulesText: renderRules(plaintext.redactionRules) };
  }

  /** The owner's ACTIVE house style (DEPARTMENT + id, or TENANT + null). */
  private async loadHouseStyle(tenantId: string, scope: PipelinePolicyScope, departmentId: string | null): Promise<StyleProfile | null> {
    const row = await this.houseStyleRepository.findActive(tenantId, scope, departmentId);
    if (!row || row.tenantId !== tenantId) return null;

    const plaintext = this.secretsService
      ? await decryptHouseStyleFields(row, this.secretsService)
      : { styleText: row.styleText ?? null, redactionRules: row.redactionRules ?? null };
    return { kind: 'house', id: row.id, styleText: normalise(plaintext.styleText), rulesText: renderRules(plaintext.redactionRules) };
  }
}

function normalise(text: string | null | undefined): string | null {
  return typeof text === 'string' && text.trim() ? text.trim() : null;
}

/** The rules as prompt instructions (TASK-1034 R3), or null when absent or malformed. */
function renderRules(ruleSet: unknown): string | null {
  if (!ruleSet) return null;
  try {
    return renderDnaRedactionRulesText(validateRedactionRuleSet(ruleSet).rules) || null;
  } catch {
    return null;
  }
}
