/* eslint-disable unused-imports/no-unused-imports */
/* eslint-disable @typescript-eslint/no-unused-vars */
/* eslint-disable @typescript-eslint/no-explicit-any */

import { BaseTenantDataModel, VirtualDbProperty } from '../../../common';
import { JsonValue } from '../../../interfaces';
import * as Enums from '../../../enums';
import * as Models from './';

export class SummaryMeta extends BaseTenantDataModel {
  public contextItemId: string;
  public aiModelId: string | null;
  public aiModelVersion: string | null;
  public promptVersion: string | null;
  public processingTimeMs: number | null;
  public inputTokens: number | null;
  public outputTokens: number | null;
  // AD-1 generation-stats headline fields.
  public stopReason: string | null;
  public ttftMs: number | null;
  public tokensPerSecond: number | null;
  public cacheHit: boolean | null;
  public qualityScore: number | null;
  public caseNoteIds: string[];
  public preSummaryIds: string[];
  public previousSummaryIds: string[];
  public generatedAt: Date | null;
  public promptResolvedFrom: string | null;
  public resolvedPromptId: string | null;
  public documentTemplateSlug: string | null;
  public documentTemplateVersionId: string | null;
  public documentTemplateResolvedFrom: string | null;
  public documentTemplateResolvedVia: string | null;
  public documentTemplateVisitTypeKey: string | null;
  public writingStyleProfileId: string | null;
  public writingStyleResolvedFrom: string | null;
  public writingStyleRulesOnly: boolean | null;
  public sessionAgentId: string | null;
  public sessionAgentPromptVersion: string | null;
  // Clinical-harness sensor scores + citation provenance
  public entityFaithfulnessScore: number | null;
  public coverageScore: number | null;
  public ragTriadScore: number | null;
  // Plaintext citationsMap / guardrailDecisions columns
  // DROPPED; persistence is ciphertext-only. The entity keeps these as transient
  // fields repopulated by repository decrypt-on-read.
  public attestationRef: string | null;
  public modelName: string | null;
  // Two-phase (optimistic) assurance state
  public gateDecision: string | null;
  public assuranceCompletedAt: Date | null;
  // Vault-Transit ciphertext columns + shared key version.
  public encryptedCitationsMap: Uint8Array | null;
  public encryptedGuardrailDecisions: Uint8Array | null;
  public keyVersion: number | null;
  public redactionApplied: boolean | null;
  public encryptedRedactionManifest: Uint8Array | null;
  public coverageStatus: string | null;
  public coverageGapCount: number | null;
  public encryptedCoverageReport: Uint8Array | null;
  public budgetStrategy: string | null;
  public noteInputDigest: string | null;
  @VirtualDbProperty()
  public ContextItem: Models.ContextItem | undefined;

  constructor(data: SummaryMeta & BaseTenantDataModel) {
    super(data);
    this.contextItemId = data.contextItemId;
    this.aiModelId = data.aiModelId;
    this.aiModelVersion = data.aiModelVersion;
    this.promptVersion = data.promptVersion;
    this.processingTimeMs = data.processingTimeMs;
    this.inputTokens = data.inputTokens;
    this.outputTokens = data.outputTokens;
    this.stopReason = data.stopReason;
    this.ttftMs = data.ttftMs;
    this.tokensPerSecond = data.tokensPerSecond;
    this.cacheHit = data.cacheHit;
    this.qualityScore = data.qualityScore;
    this.caseNoteIds = data.caseNoteIds ?? [];
    this.preSummaryIds = data.preSummaryIds ?? [];
    this.previousSummaryIds = data.previousSummaryIds ?? [];
    this.generatedAt = data.generatedAt;
    this.promptResolvedFrom = data.promptResolvedFrom;
    this.resolvedPromptId = data.resolvedPromptId;
    this.documentTemplateSlug = data.documentTemplateSlug;
    this.documentTemplateVersionId = data.documentTemplateVersionId;
    this.documentTemplateResolvedFrom = data.documentTemplateResolvedFrom;
    this.documentTemplateResolvedVia = data.documentTemplateResolvedVia;
    this.documentTemplateVisitTypeKey = data.documentTemplateVisitTypeKey;
    this.writingStyleProfileId = data.writingStyleProfileId;
    this.writingStyleResolvedFrom = data.writingStyleResolvedFrom;
    this.writingStyleRulesOnly = data.writingStyleRulesOnly;
    this.sessionAgentId = data.sessionAgentId;
    this.sessionAgentPromptVersion = data.sessionAgentPromptVersion;
    this.entityFaithfulnessScore = data.entityFaithfulnessScore;
    this.coverageScore = data.coverageScore;
    this.ragTriadScore = data.ragTriadScore;
    this.attestationRef = data.attestationRef;
    this.modelName = data.modelName;
    this.gateDecision = data.gateDecision;
    this.assuranceCompletedAt = data.assuranceCompletedAt;
    this.encryptedCitationsMap = data.encryptedCitationsMap;
    this.encryptedGuardrailDecisions = data.encryptedGuardrailDecisions;
    this.keyVersion = data.keyVersion;
    this.redactionApplied = data.redactionApplied;
    this.encryptedRedactionManifest = data.encryptedRedactionManifest;
    this.coverageStatus = data.coverageStatus;
    this.coverageGapCount = data.coverageGapCount;
    this.encryptedCoverageReport = data.encryptedCoverageReport;
    this.budgetStrategy = data.budgetStrategy;
    this.noteInputDigest = data.noteInputDigest;
    this.ContextItem = data.ContextItem;
  }
}
