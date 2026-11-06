/**
 * TASK-1047 FC-3 — the governed-prompt registry.
 *
 * Authoring time (PromptTemplate approve, agent publish, promote-to-system, the boot backfill):
 * every static prompt piece is screened ONCE by guardrail — prompt safety, jailbreak/injection, PII —
 * and its verdict recorded against `sha256(text)` under guardrail's policy version. Call time: a
 * system message is governed iff every piece digest is PASS under the CURRENT policy version.
 *
 * TASK-1059 C-3 (owner OD-2): screening an AUTHORED unit also asks guardrail's medical-scope judge
 * (`scope: "prompt"`, the whole unit in ONE call), so authored prompts are judged for medical scope
 * here, before saving, and never at runtime. Platform pieces are never judged for scope. Off scope
 * refuses the unit: `PROMPT_SCREENING_UNSAFE` with `check: medical_scope` and the off-scope keys.
 *
 * TASK-1131 OD-2: that one refusal, and no other, can be lifted for a prompt template by an audited
 * super-admin override (`registerMedicalScopeOverride`); the screen still runs first.
 *
 * Fail-closed throughout (OD-4): a guardrail that cannot answer, a check that could not run, or an
 * unknown policy version yields `PROMPT_SCREENING_UNAVAILABLE` and registers nothing, so a piece is
 * never governed without a verdict. No text is stored or logged — digests, codes and check names.
 *
 * TASK-1079 r17 (owner decision D3b) — rule R1 stands (a never-screened published prompt is NOT governed), so
 * the store must be WARM before traffic: the boot backfill starts at once (no delay unless
 * `governedPrompt.backfillInitialDelayMs` says so), screens the agents the live consultation path uses
 * (`governedPrompt.backfillPriorityCapabilities`, matched against their `capability:*` tags) and the templates
 * they pin first, and is throttled (`backfillConcurrency`, `backfillSpacingMs`) so it never saturates
 * guardrail / NLP.
 *
 * TASK-1072 — self-heal: the store can be emptied or go stale under a RUNNING gateway (a DB reset after
 * boot left every published agent un-governed until the next restart). A periodic staleness probe, and a
 * debounced probe on a call-time miss, run the backfill whenever a published source has a piece with no
 * verdict under its tenant's current policy version.
 */
import { Inject, Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ClsService } from 'nestjs-cls';
import {
  GovernedPromptPieceKind,
  GovernedPromptPieceRepository,
  GovernedPromptSourceType,
  GovernedPromptVerdict,
  ResourceType,
  SYSTEM_TENANT_ID,
  SysEventType,
} from '@arcaai/domains';
import type { JsonValue } from '@arcaai/domains';
import { OUTPUT_LANGUAGE_POLICY_FRAGMENT_KEY } from '@arcaai/types';
import { BaseService } from '../../common';
import { IActiveUserContext } from '../../interfaces';
import { IAppSettingsService } from '../baseServices/_meta/appSettings/IAppSettingsService';
import { IRedisCacheService } from '../baseServices/redis/redis-cache.service';
import { pieceDigest, piecesFromResolvedPrompt, templateBodyPieces } from './governed-pieces';
import { GuardrailPromptScreenClient, PromptScreeningUnavailableError, type PromptScreenOutcome } from './guardrail-prompt-screen.client';
import type {
  GovernedPieceFinding,
  GovernedPieceInput,
  GovernedPromptSourceKind,
  GovernedScreeningResult,
  IGovernedPromptRegistry,
} from './IGovernedPromptRegistry';
import { MEDICAL_SCOPE_CHECK, isBlockingPromptFinding, isOverridableScreeningRefusal, windowCounts } from './IGovernedPromptRegistry';

/** FC-3 — how long the guardrail policy version is trusted before it is re-read. */
const POLICY_VERSION_TTL_MS = 60_000;
/** An unknown policy version is re-asked sooner, so a guardrail that comes back is noticed. */
const POLICY_VERSION_NEGATIVE_TTL_MS = 5_000;
/** FC-3 — the call-time verdict cache: `(tenant, digest, policyVersion)`, TTL 300 s. */
const VERDICT_TTL_MS = 300_000;
const VERDICT_CACHE_MAX = 10_000;
/** Region keys are a digest prefix: unique per distinct text in practice, and never text. */
const REGION_KEY_CHARS = 16;
/**
 * The boot backfill's bounded concurrency (sources in flight at once), and the pause after each screened
 * source. One source at a time: a boot backfill must not saturate NLP (TASK-1047 validation: 2 parallel
 * sources tripped guardrail's breaker). Code defaults; `governedPrompt.backfillConcurrency` /
 * `governedPrompt.backfillSpacingMs` override them (TASK-1079 r17).
 */
const DEFAULT_BACKFILL_CONCURRENCY = 1;
const DEFAULT_BACKFILL_SPACING_MS = 1_000;
/**
 * TASK-1079 r17 — the capabilities the live consultation path depends on, screened first (warm-start
 * pre-summary, running note, finalization, fact ledger). `governedPrompt.backfillPriorityCapabilities` overrides.
 */
const DEFAULT_BACKFILL_PRIORITY_CAPABILITIES: readonly string[] = ['pre-summary', 'summarization', 'finalization', 'fact-ledger'];
const CAPABILITY_TAG_PREFIX = 'capability:';
/**
 * TASK-1049 F2 — a policy-change re-screen: bounded concurrency greater than one (the boot pass's single
 * lane is for a cold NLP), and a short delay so guardrail has dropped its cached config (the gateway
 * publishes `guardrail:config:invalidate` first) before the new policy version is read. Code defaults;
 * `governedPrompt.rescreenConcurrency` / `governedPrompt.rescreenDelayMs` override them.
 */
const DEFAULT_RESCREEN_CONCURRENCY = 3;
const DEFAULT_RESCREEN_DELAY_MS = 2_000;
/** Backfill retry backoff (code defaults; `governedPrompt.backfillRetry{Min,Max}Ms` override them). */
const DEFAULT_BACKFILL_RETRY_MIN_MS = 30_000;
const DEFAULT_BACKFILL_RETRY_MAX_MS = 900_000;
/**
 * The boot pass waits this long (`governedPrompt.backfillInitialDelayMs`). 0: the store must be warm before
 * traffic (TASK-1079 r17); a cold NLP only leaves sources UNAVAILABLE, which the retry backoff picks up.
 */
const DEFAULT_BACKFILL_INITIAL_DELAY_MS = 0;
/**
 * TASK-1072 — the self-heal probe. Code defaults; `governedPrompt.reconcileIntervalMs` (0 = off) and
 * `governedPrompt.reconcileOnMissDebounceMs` override them. The triggered pass runs under a Redis
 * `SET NX EX` lock so replicas do not screen the same sources at once (the TTL bounds a lost release).
 */
const DEFAULT_RECONCILE_INTERVAL_MS = 300_000;
const DEFAULT_RECONCILE_ON_MISS_DEBOUNCE_MS = 60_000;
const RECONCILE_LOCK_KEY = 'governed-prompt:reconcile:lock';
const RECONCILE_LOCK_TTL_SECONDS = 900;
type ReconcileTrigger = 'periodic' | 'governance_miss';
/** The check guardrail names an injection/jailbreak verdict by (`INBOUND_TASKS`). */
const INJECTION_CHECK = 'jailbreak_detection';
/** TASK-1063 — true for a piece the tenant authored (the only text the medical-scope judge sees). */
function isAuthoredText(piece: GovernedPieceInput): boolean {
  return (
    piece.sourceType !== 'PLATFORM' &&
    piece.kind !== 'PLATFORM' &&
    piece.kind !== 'LANGUAGE' &&
    piece.kind !== 'CONTRACT' &&
    piece.sourceKey !== OUTPUT_LANGUAGE_POLICY_FRAGMENT_KEY
  );
}

type FindingCode = GovernedPieceFinding['code'];

/** One code a screen produced for a piece, with the guardrail checks behind it (names only). */
interface PieceCode {
  readonly code: FindingCode;
  readonly checks: readonly string[];
  /** Set for a medical-scope refusal: the off-scope region keys. */
  readonly regions?: readonly string[];
  /** TASK-1131 AC-2 — set for a medical-scope refusal when guardrail reported them. */
  readonly windows?: number;
  readonly offScopeWindows?: number;
}

interface DistinctPiece {
  readonly piece: GovernedPieceInput;
  readonly digest: string;
  readonly regionKey: string;
}

export interface GovernedBackfillFailure {
  readonly sourceType: GovernedPromptSourceKind;
  readonly sourceId: string | null;
  readonly tenantId: string;
  readonly codes: readonly FindingCode[];
}

export interface GovernedBackfillSummary {
  readonly policyVersion: string | null;
  readonly skipped?: 'policy_version_unknown';
  readonly sources: number;
  readonly alreadyGoverned: number;
  readonly screened: number;
  readonly passed: number;
  readonly failed: number;
  readonly unavailable: number;
  readonly failures: readonly GovernedBackfillFailure[];
}

/** A small insertion-ordered LRU with a per-entry TTL (no dependency for ~30 lines). */
class TtlLru<V> {
  private readonly entries = new Map<string, { value: V; expiresAt: number }>();
  constructor(
    private readonly max: number,
    private readonly ttlMs: number,
  ) {}

  get(key: string): V | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) {
      this.entries.delete(key);
      return undefined;
    }
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  set(key: string, value: V): void {
    this.entries.delete(key);
    this.entries.set(key, { value, expiresAt: Date.now() + this.ttlMs });
    while (this.entries.size > this.max) {
      const oldest = this.entries.keys().next().value as string;
      this.entries.delete(oldest);
    }
  }
}

function toPieceKind(kind: GovernedPieceInput['kind']): GovernedPromptPieceKind {
  return GovernedPromptPieceKind[kind];
}

interface BackfillSource {
  readonly tenantId: string;
  readonly sourceType: GovernedPromptSourceKind;
  readonly sourceId: string;
  readonly pieces: GovernedPieceInput[];
  /** TASK-1079 r17 — index into the priority capability list (lower screens first); `Infinity` = not on the live path. */
  readonly priority: number;
}

/** The `<name>` of every `capability:<name>` tag. */
function capabilityNames(tags: readonly string[] | null | undefined): string[] {
  return (tags ?? []).filter((tag) => tag.startsWith(CAPABILITY_TAG_PREFIX)).map((tag) => tag.slice(CAPABILITY_TAG_PREFIX.length));
}

/** Every prompt template a frozen `resolvedPrompt` pins (a template body, or the template fragments of a composite). */
function pinnedTemplateIds(compiledConfig: unknown): string[] {
  const prompt = (compiledConfig as { resolvedPrompt?: unknown } | null)?.resolvedPrompt as
    | { source?: unknown; promptTemplateId?: unknown; fragments?: unknown }
    | null
    | undefined;
  if (!prompt || typeof prompt !== 'object') return [];
  const ids: unknown[] =
    prompt.source === 'composite' && Array.isArray(prompt.fragments)
      ? prompt.fragments.map((fragment) => (fragment as { promptTemplateId?: unknown } | null)?.promptTemplateId)
      : [prompt.promptTemplateId];
  return ids.filter((id): id is string => typeof id === 'string' && id.length > 0);
}

function toSourceType(sourceType: GovernedPromptSourceKind): GovernedPromptSourceType {
  return GovernedPromptSourceType[sourceType];
}

/** TASK-1131 — the ledger marker a rescreen writes for text an override approved under an earlier policy. */
const OVERRIDE_CARRIED_CODE = 'PROMPT_SCREENING_OVERRIDE_CARRIED';

/** Whether a ledger row's PASS came from an audited override rather than a verdict. */
function isOverriddenRow(row: { findings?: unknown }): boolean {
  return Array.isArray(row.findings) && row.findings.some((entry) => (entry as { overridden?: unknown } | null)?.overridden === true);
}

@Injectable()
export class GovernedPromptRegistryService extends BaseService implements IGovernedPromptRegistry, OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(GovernedPromptRegistryService.name);
  private readonly verdicts = new TtlLru<boolean>(VERDICT_CACHE_MAX, VERDICT_TTL_MS);
  /** Guardrail resolves its policy version PER TENANT (L5), so the cache is keyed by tenant. */
  private readonly policyVersions = new Map<string, { value: string | null; expiresAt: number }>();
  private readonly policyVersionInFlight = new Map<string, Promise<string | null>>();
  /** `${policyVersion}|${digest}` of platform pieces already handled in this process. */
  private readonly platformHandled = new Set<string>();
  /**
   * TASK-1050 (owner rule R1: authored prompts are validated at authoring time, never at call time) —
   * `${policyVersion}|${digest}` of platform pieces whose authoring screen is still RUNNING in this
   * process. They count as governed for a call that cannot wait for the verdict; a FAIL ends that.
   */
  private readonly platformInFlight = new Set<string>();
  private readonly background = new Set<Promise<unknown>>();
  /** Backfill retry state: one pass at a time, one pending timer, backoff attempt counter. */
  private passInFlight: Promise<void> | null = null;
  private fullPassPending = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryAttempt = 0;
  private destroyed = false;
  /** F2 — tenants with a re-screen scheduled but not yet started (a burst of writes coalesces into one). */
  private readonly rescreenPending = new Set<string>();
  /** The last SYSTEM policy version actually read (a failed read never overwrites it). */
  private lastSystemPolicyVersion: string | null = null;
  /** TASK-1072 — the periodic staleness probe's timer, the one probe in flight, the last on-miss probe. */
  private reconcileTimer: ReturnType<typeof setTimeout> | null = null;
  private reconcileInFlight = false;
  private lastMissProbeAt = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly repository: GovernedPromptPieceRepository,
    private readonly screenClient: GuardrailPromptScreenClient,
    protected override readonly eventEmitter: EventEmitter2,
    @Inject(ClsService) protected override readonly clsService: ClsService<IActiveUserContext>,
    @Optional() @Inject(IAppSettingsService) private readonly appSettings?: IAppSettingsService,
    @Optional() @Inject(IRedisCacheService) private readonly redis?: IRedisCacheService,
  ) {
    super(eventEmitter, clsService, ResourceType.GovernedPromptPiece);
  }

  // ============================================================
  // Authoring time
  // ============================================================

  /**
   * TASK-1059 C-3: the public entry judges medical scope only when the caller passes
   * `{ judgeMedicalScope: true }` (the EXPLICIT SAVE paths: template approve, agent validate/publish,
   * promote-to-system); an unknown caller never judges. The boot backfill and the
   * tenant rescreen go through `screenAs(…, false)` and never judge medical scope.
   */
  async screenAndRegister(
    tenantId: string,
    pieces: readonly GovernedPieceInput[],
    options?: { judgeMedicalScope?: boolean },
  ): Promise<GovernedScreeningResult> {
    return this.screenAs(tenantId, tenantId, pieces, options?.judgeMedicalScope ?? false);
  }

  /**
   * Screen under `screenTenantId`'s guardrail configuration and policy version, and record the
   * verdicts as owned by `ownerTenantId`. The two differ only for platform pieces: owned by SYSTEM,
   * screened under the request tenant's version (a tenant that overrides a guardrail selection has
   * its own version, and a SYSTEM row under THAT version is what its calls look up).
   *
   * `judgeMedicalScope` (TASK-1059 C-3): true for an AUTHORED unit only; platform pieces are never
   * judged for medical scope.
   */
  private async screenAs(
    screenTenantId: string,
    ownerTenantId: string,
    pieces: readonly GovernedPieceInput[],
    judgeMedicalScope: boolean,
  ): Promise<GovernedScreeningResult> {
    const tenantId = ownerTenantId;
    const digests = pieces.map((piece) => pieceDigest(piece.text));
    if (pieces.length === 0) return { passed: true, policyVersion: await this.currentPolicyVersion(screenTenantId), digests: [], findings: [] };

    const distinct = this.distinct(pieces);
    const policyVersion = await this.currentPolicyVersion(screenTenantId);
    if (policyVersion === null) {
      return { passed: false, policyVersion, digests, findings: distinct.map((one) => this.unavailable(one, 'guardrail policy version unknown')) };
    }

    const passing = await this.repository.findPassing(
      tenantId,
      distinct.map((one) => one.digest),
      policyVersion,
    );
    // TASK-1131 — an override governs the body it approved; it is never a verdict to reuse. An explicit
    // save judges overridden text again, so a PASS row can't carry an unaudited approval.
    const known = new Set(passing.filter((row) => !(judgeMedicalScope && isOverriddenRow(row))).map((row) => row.digest));
    const toScreen = distinct.filter((one) => !known.has(one.digest));
    if (toScreen.length === 0) return { passed: true, policyVersion, digests, findings: [] };
    // A refusal must not replace the overridden PASS the live body runs on.
    const overriddenHere = new Set(passing.filter((row) => row.tenantId === tenantId && isOverriddenRow(row)).map((row) => row.digest));
    // A rescreen after a policy change has no judge: the new row says the text is still an override.
    const carried = judgeMedicalScope
      ? new Set<string>()
      : new Set(
          (await this.repository.findVerdicts(tenantId, toScreen.map((one) => one.digest)))
            .filter(isOverriddenRow)
            .map((row) => row.digest),
        );

    let perPiece: Map<string, PieceCode[] | 'unavailable'>;
    try {
      // The medical judge sees the WHOLE authored unit, already-PASS pieces included, so a short piece
      // shares a window with the substantive text and a retry can never skip the judge.
      perPiece = await this.screen(screenTenantId, toScreen, judgeMedicalScope ? distinct : null);
    } catch (error) {
      if (!(error instanceof PromptScreeningUnavailableError)) throw error;
      return { passed: false, policyVersion, digests, findings: toScreen.map((one) => this.unavailable(one, 'guardrail screening unavailable')) };
    }

    const findings: GovernedPieceFinding[] = [];
    for (const one of toScreen) {
      const verdict = perPiece.get(one.digest) ?? [];
      if (verdict === 'unavailable') {
        findings.push(this.unavailable(one, 'a guardrail check could not run'));
        continue;
      }
      const pieceFindings = verdict.map((entry) => this.finding(one, entry));
      findings.push(...pieceFindings);
      if (overriddenHere.has(one.digest) && pieceFindings.some(isBlockingPromptFinding)) continue;
      await this.register(tenantId, one, policyVersion, pieceFindings, false, carried.has(one.digest));
    }
    return { passed: !findings.some(isBlockingPromptFinding), policyVersion, digests, findings };
  }

  /**
   * TASK-1131 AC-13 — the refused pieces of an audited override become PASS under the version they were
   * refused under, replacing their FAIL rows. Only the pieces the screen actually refused: the rest already
   * hold a PASS of their own. The screen is the proof, so a result that is not an overridable refusal is
   * refused here too, whoever calls.
   */
  async registerMedicalScopeOverride(tenantId: string, pieces: readonly GovernedPieceInput[], screening: GovernedScreeningResult): Promise<void> {
    const { policyVersion, findings } = screening;
    if (policyVersion === null || !isOverridableScreeningRefusal(findings)) {
      throw new Error('Only a medical-scope refusal under a known policy version can be overridden.');
    }
    const refused = new Set(findings.filter(isBlockingPromptFinding).map((finding) => finding.digest));
    await Promise.all(
      this.distinct(pieces)
        .filter((one) => refused.has(one.digest))
        .map((one) =>
          this.register(
            tenantId,
            one,
            policyVersion,
            findings.filter((finding) => finding.digest === one.digest),
            true,
          ),
        ),
    );
  }

  async registerPlatformPieces(pieces: readonly GovernedPieceInput[], tenantId: string = SYSTEM_TENANT_ID): Promise<void> {
    // swallow-ok: an unknown policy version means "cannot register yet"; the composer's call takes the full-screening path.
    const policyVersion = await this.currentPolicyVersion(tenantId).catch(() => null);
    if (policyVersion === null || pieces.length === 0) return;
    const fresh = this.distinct(pieces).filter((one) => !this.platformHandled.has(`${policyVersion}|${one.digest}`));
    if (fresh.length === 0) return;
    for (const one of fresh) {
      this.platformHandled.add(`${policyVersion}|${one.digest}`);
      this.platformInFlight.add(`${policyVersion}|${one.digest}`);
    }
    // Resolves once screened (TASK-1047 V7): the note composer awaits it before verifying; the egress
    // enrichment still calls it fire-and-forget.
    const work = this.screenAs(
      tenantId,
      SYSTEM_TENANT_ID,
      fresh.map((one) => one.piece),
      false,
    )
      .then((result) => {
        // Unavailable ⇒ forget, so a later compose retries; a real verdict (PASS or FAIL) stays handled.
        for (const finding of result.findings) {
          if (finding.code === 'PROMPT_SCREENING_UNAVAILABLE') this.platformHandled.delete(`${policyVersion}|${finding.digest}`);
        }
        if (!result.passed) {
          this.logger.warn({
            message: 'governed-prompt.platform.refused',
            findings: result.findings.map(({ code, pieceKey, digest }) => ({ code, pieceKey, digest })),
          });
        }
      })
      .catch((error: unknown) => {
        for (const one of fresh) this.platformHandled.delete(`${policyVersion}|${one.digest}`);
        this.logger.warn({ message: 'governed-prompt.platform.failed', error: error instanceof Error ? error.name : 'unknown' });
      })
      .finally(() => {
        for (const one of fresh) this.platformInFlight.delete(`${policyVersion}|${one.digest}`);
      });
    this.track(work);
    await work;
  }

  /**
   * TASK-1049 F11 — screen authored text that has no governed-piece row type (a workflow node's prompt
   * variables and binding templates, a DNA_ANALYSIS template before use) WITHOUT registering it.
   * Fail-closed exactly like {@link screenAndRegister}: an unknown policy version or an unavailable screen
   * is `PROMPT_SCREENING_UNAVAILABLE`, which never passes.
   */
  async validateAuthoredPieces(tenantId: string, pieces: readonly GovernedPieceInput[]): Promise<GovernedScreeningResult> {
    const digests = pieces.map((piece) => pieceDigest(piece.text));
    const policyVersion = await this.currentPolicyVersion(tenantId);
    if (pieces.length === 0) return { passed: true, policyVersion, digests, findings: [] };
    const distinct = this.distinct(pieces);
    if (policyVersion === null) {
      return { passed: false, policyVersion, digests, findings: distinct.map((one) => this.unavailable(one, 'guardrail policy version unknown')) };
    }
    let perPiece: Map<string, PieceCode[] | 'unavailable'>;
    try {
      perPiece = await this.screen(tenantId, distinct, distinct);
    } catch (error) {
      if (!(error instanceof PromptScreeningUnavailableError)) throw error;
      return { passed: false, policyVersion, digests, findings: distinct.map((one) => this.unavailable(one, 'guardrail screening unavailable')) };
    }
    const findings: GovernedPieceFinding[] = [];
    for (const one of distinct) {
      const verdict = perPiece.get(one.digest) ?? [];
      if (verdict === 'unavailable') findings.push(this.unavailable(one, 'a guardrail check could not run'));
      else findings.push(...verdict.map((entry) => this.finding(one, entry)));
    }
    return { passed: !findings.some(isBlockingPromptFinding), policyVersion, digests, findings };
  }

  // ============================================================
  // Policy change (TASK-1049 F2)
  // ============================================================

  /**
   * `tenantId`'s guardrail policy changed (the gateway's `TenantGuardrailPolicy` write): its policy
   * version moved, so every verdict it held is void and its governed sources would be screened at CALL
   * time until re-registered. Re-screen them in the background — after `governedPrompt.rescreenDelayMs`,
   * with `governedPrompt.rescreenConcurrency` (> 1) sources in flight — under the freshly read version.
   * SYSTEM is every tenant's fallback tier, so a SYSTEM change re-screens every tenant. A burst of writes
   * for one tenant coalesces into one pass. Never throws; UNAVAILABLE sources take the backfill's retry.
   */
  scheduleTenantRescreen(tenantId: string): void {
    if (this.destroyed || this.rescreenPending.has(tenantId) || this.rescreenPending.has(SYSTEM_TENANT_ID)) return;
    this.rescreenPending.add(tenantId);
    const delayMs = this.settingMsAllowZero('governedPrompt.rescreenDelayMs', DEFAULT_RESCREEN_DELAY_MS);
    const work = new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, delayMs);
      timer.unref?.();
    })
      .then(() => {
        this.rescreenPending.delete(tenantId);
        if (this.destroyed) return undefined;
        // Forget the version the change voided, so the pass (and every later call) reads the new one.
        if (tenantId === SYSTEM_TENANT_ID) this.policyVersions.clear();
        else this.policyVersions.delete(tenantId);
        const concurrency = Math.max(2, Math.floor(this.settingMs('governedPrompt.rescreenConcurrency', DEFAULT_RESCREEN_CONCURRENCY)));
        return this.clsService.run(() =>
          this.runBackfill(undefined, { tenantId: tenantId === SYSTEM_TENANT_ID ? undefined : tenantId, concurrency }),
        );
      })
      .then((summary) => {
        if (summary) this.scheduleRetryIfNeeded(summary);
      })
      .catch((error: unknown) => {
        this.rescreenPending.delete(tenantId);
        this.logger.warn({ message: 'governed-prompt.rescreen.failed', tenantId, error: error instanceof Error ? error.message : 'unknown' });
      });
    this.track(work);
  }

  // ============================================================
  // Call time
  // ============================================================

  async areGoverned(tenantId: string, digests: readonly string[]): Promise<boolean> {
    const unique = [...new Set(digests)];
    if (unique.length === 0) return false;
    const policyVersion = await this.currentPolicyVersion(tenantId);
    // An unknown policy version is guardrail being down, not a stale store: no probe.
    if (policyVersion === null) return false;

    // Only PASS is cached. A miss is re-read every time: the platform pieces of a fresh tenant register in
    // the background after its first call, and a cached `false` kept a whole consultation ungoverned for
    // the verdict TTL (TASK-1047 V7). A miss costs one indexed lookup.
    const misses = unique.filter((digest) => this.verdicts.get(this.verdictKey(tenantId, digest, policyVersion)) !== true);
    if (misses.length === 0) return true;

    const passing = new Set((await this.repository.findPassing(tenantId, misses, policyVersion)).map((row) => row.digest));
    for (const digest of misses) if (passing.has(digest)) this.verdicts.set(this.verdictKey(tenantId, digest, policyVersion), true);
    // R1 (owner, TASK-1050): authored text is validated at authoring time, never at call time. A platform piece
    // still being screened, or a piece that PASSED under an earlier policy version and has no verdict yet under
    // this one (its re-screen is pending), is governed — never cached. A FAIL under this version is not.
    const pending = misses.filter((digest) => !passing.has(digest) && !this.platformInFlight.has(`${policyVersion}|${digest}`));
    if (pending.length === 0) return true;
    const verdicts = (await this.repository.findVerdicts?.(tenantId, pending)) ?? [];
    const governed = pending.every((digest) => {
      const rows = verdicts.filter((row) => row.digest === digest);
      return !rows.some((row) => row.policyVersion === policyVersion) && rows.some((row) => String(row.verdict) === 'PASS');
    });
    // TASK-1072: a miss may mean the store was emptied under us — ask the (debounced, async) probe.
    if (!governed) this.requestReconcileOnMiss();
    return governed;
  }

  async currentPolicyVersion(tenantId: string = SYSTEM_TENANT_ID): Promise<string | null> {
    const cached = this.policyVersions.get(tenantId);
    if (cached && cached.expiresAt > Date.now()) return cached.value;
    let inFlight = this.policyVersionInFlight.get(tenantId);
    if (!inFlight) {
      inFlight = this.screenClient
        .fetchPolicyVersion(tenantId)
        // swallow-ok: an unknown policy version IS the fail-closed answer (nothing is governed while it is null).
        .catch(() => null)
        .then((value) => {
          this.noteSystemPolicyVersion(tenantId, value);
          this.policyVersions.set(tenantId, {
            value,
            expiresAt: Date.now() + (value === null ? POLICY_VERSION_NEGATIVE_TTL_MS : POLICY_VERSION_TTL_MS),
          });
          return value;
        })
        .finally(() => {
          this.policyVersionInFlight.delete(tenantId);
        });
      this.policyVersionInFlight.set(tenantId, inFlight);
    }
    return inFlight;
  }

  // ============================================================
  // Boot backfill (§5.5)
  // ============================================================

  /**
   * Never blocks boot: the backfill runs in the background and logs its outcome. It starts after
   * `governedPrompt.backfillInitialDelayMs` (default 0 = at once, TASK-1079 r17) — an operator whose NLP is
   * slow to load can raise it; sources left UNAVAILABLE by a cold NLP are retried with backoff regardless.
   */
  onApplicationBootstrap(): void {
    const configured =
      this.appSettings?.getValueWithDefault<number>('governedPrompt.backfillInitialDelayMs', DEFAULT_BACKFILL_INITIAL_DELAY_MS) ??
      DEFAULT_BACKFILL_INITIAL_DELAY_MS;
    const delayMs = Number.isFinite(configured) && configured >= 0 ? configured : DEFAULT_BACKFILL_INITIAL_DELAY_MS;
    this.scheduleReconcileProbe();
    if (delayMs === 0) {
      this.startPass();
      return;
    }
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.startPass();
    }, delayMs);
    this.retryTimer.unref?.();
  }

  onModuleDestroy(): void {
    this.destroyed = true;
    this.clearRetryTimer();
    if (this.reconcileTimer) clearTimeout(this.reconcileTimer);
    this.reconcileTimer = null;
  }

  // ============================================================
  // Self-heal (TASK-1072)
  // ============================================================

  /** Arms the next periodic probe (`governedPrompt.reconcileIntervalMs`, 0 = off; re-read each tick). */
  private scheduleReconcileProbe(): void {
    if (this.destroyed) return;
    const intervalMs = this.settingMsAllowZero('governedPrompt.reconcileIntervalMs', DEFAULT_RECONCILE_INTERVAL_MS);
    if (intervalMs === 0) return;
    this.reconcileTimer = setTimeout(() => {
      this.reconcileTimer = null;
      this.reconcile('periodic');
      this.scheduleReconcileProbe();
    }, intervalMs);
    this.reconcileTimer.unref?.();
  }

  /** A call-time miss: at most one probe per `governedPrompt.reconcileOnMissDebounceMs`; never awaited. */
  private requestReconcileOnMiss(): void {
    const now = Date.now();
    const debounceMs = this.settingMsAllowZero('governedPrompt.reconcileOnMissDebounceMs', DEFAULT_RECONCILE_ON_MISS_DEBOUNCE_MS);
    if (now - this.lastMissProbeAt < debounceMs) return;
    this.lastMissProbeAt = now;
    this.reconcile('governance_miss');
  }

  /**
   * Cheap staleness probe; when a published source has a piece with NO verdict under its tenant's current
   * policy version, run a full (single-flight, idempotent) backfill under the replica lock. A FAIL under the
   * current version is a verdict, not staleness. Never throws.
   */
  private reconcile(trigger: ReconcileTrigger): void {
    if (this.destroyed || this.reconcileInFlight || this.passInFlight) return;
    this.reconcileInFlight = true;
    const work = this.clsService
      .run(async () => {
        const { stale, sources } = await this.probeStaleness();
        if (stale === 0 || this.destroyed) return;
        if (!(await this.acquireReconcileLock())) {
          this.logger.debug({ message: 'governed-prompt.reconcile.locked', trigger, stale });
          return;
        }
        try {
          this.logger.log({ message: 'governed-prompt.backfill.triggered', reason: 'stale_detected', trigger, stale, sources });
          this.startPass();
          if (this.passInFlight) await this.passInFlight;
        } finally {
          await this.releaseReconcileLock();
        }
      })
      .catch((error: unknown) => {
        this.logger.warn({ message: 'governed-prompt.reconcile.failed', trigger, error: error instanceof Error ? error.message : 'unknown' });
      })
      .finally(() => {
        this.reconcileInFlight = false;
      });
    this.track(work);
  }

  /** Sources with at least one piece that has no verdict under its tenant's current policy version. */
  private async probeStaleness(): Promise<{ stale: number; sources: number }> {
    if ((await this.currentPolicyVersion()) === null) return { stale: 0, sources: 0 };
    const sources = await this.collectSources();
    let stale = 0;
    for (const source of sources) {
      const sourceVersion = await this.currentPolicyVersion(source.tenantId);
      if (sourceVersion === null) continue;
      const digests = [...new Set(source.pieces.map((piece) => pieceDigest(piece.text)))];
      const judged = new Set(
        this.repository.findVerdicts
          ? (await this.repository.findVerdicts(source.tenantId, digests)).filter((row) => row.policyVersion === sourceVersion).map((row) => row.digest)
          : (await this.repository.findPassing(source.tenantId, digests, sourceVersion)).map((row) => row.digest),
      );
      if (digests.some((digest) => !judged.has(digest))) stale += 1;
    }
    return { stale, sources: sources.length };
  }

  private async acquireReconcileLock(): Promise<boolean> {
    if (!this.redis) return true;
    try {
      const reply = await this.redis.eval(
        "return redis.call('SET', KEYS[1], ARGV[1], 'NX', 'EX', ARGV[2])",
        1,
        RECONCILE_LOCK_KEY,
        'held',
        RECONCILE_LOCK_TTL_SECONDS,
      );
      return reply === 'OK';
    } catch (error) {
      // Every write is an idempotent upsert, so an overlapping pass is wasteful, not harmful.
      this.logger.warn({ message: 'governed-prompt.reconcile.lock_unavailable', error: error instanceof Error ? error.name : 'unknown' });
      return true;
    }
  }

  private async releaseReconcileLock(): Promise<void> {
    if (!this.redis) return;
    // swallow-ok: the TTL bounds a lock that could not be released.
    await this.redis.del(RECONCILE_LOCK_KEY).catch(() => undefined);
  }

  /**
   * Single-flight backfill pass. `only` restricts it to those sources (a retry of the UNAVAILABLE
   * ones); no `only` is a full pass, and a full request that arrives mid-pass is queued behind it.
   */
  private startPass(only?: ReadonlySet<string>): void {
    if (this.destroyed) return;
    if (this.passInFlight) {
      if (!only) this.fullPassPending = true;
      return;
    }
    if (!only) this.retryAttempt = 0;
    this.clearRetryTimer();
    const pass = this.clsService
      .run(() => this.runBackfill(only))
      .then((summary) => this.scheduleRetryIfNeeded(summary))
      .catch((error: unknown) => {
        this.logger.warn({ message: 'governed-prompt.backfill.failed', error: error instanceof Error ? error.message : 'unknown' });
      })
      .finally(() => {
        this.passInFlight = null;
        if (this.fullPassPending) {
          this.fullPassPending = false;
          this.startPass();
        }
      });
    this.passInFlight = pass;
    this.track(pass);
  }

  /** UNAVAILABLE sources (never FAIL — a FAIL is a real verdict) are retried with bounded backoff. */
  private scheduleRetryIfNeeded(summary: GovernedBackfillSummary): void {
    if (this.destroyed) return;
    const unavailable = summary.failures.filter((failure) => failure.codes.every((code) => code === 'PROMPT_SCREENING_UNAVAILABLE'));
    // A skipped pass (policy version unknown) retries everything; otherwise only the unavailable ones.
    const only = summary.skipped
      ? undefined
      : new Set(unavailable.map((failure) => this.sourceKey(failure.tenantId, failure.sourceType, failure.sourceId)));
    if (!summary.skipped && unavailable.length === 0) {
      this.retryAttempt = 0;
      return;
    }
    const min = this.settingMs('governedPrompt.backfillRetryMinMs', DEFAULT_BACKFILL_RETRY_MIN_MS);
    const max = Math.max(min, this.settingMs('governedPrompt.backfillRetryMaxMs', DEFAULT_BACKFILL_RETRY_MAX_MS));
    const delayMs = Math.min(max, min * 2 ** this.retryAttempt);
    this.retryAttempt += 1;
    this.logger.log({ message: 'governed-prompt.backfill.retry_scheduled', unavailable: unavailable.length, delayMs });
    this.clearRetryTimer();
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.startPass(only);
    }, delayMs);
    this.retryTimer.unref?.();
  }

  private clearRetryTimer(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  private settingMsAllowZero(key: string, fallback: number): number {
    const value = this.appSettings?.getValueWithDefault<number>(key, fallback) ?? fallback;
    return Number.isFinite(value) && value >= 0 ? value : fallback;
  }

  private settingMs(key: string, fallback: number): number {
    const value = this.appSettings?.getValueWithDefault<number>(key, fallback) ?? fallback;
    return Number.isFinite(value) && value > 0 ? value : fallback;
  }

  /** A changed SYSTEM policy version invalidates every verdict, so it kicks a (single-flight) full pass. */
  private noteSystemPolicyVersion(tenantId: string, value: string | null): void {
    if (tenantId !== SYSTEM_TENANT_ID || value === null) return;
    const previous = this.lastSystemPolicyVersion;
    this.lastSystemPolicyVersion = value;
    if (previous !== null && previous !== value) this.startPass();
  }

  private sourceKey(tenantId: string, sourceType: string, sourceId: string | null): string {
    return `${tenantId}|${sourceType}|${sourceId ?? ''}`;
  }

  /**
   * Screen every PUBLISHED agent and every APPROVED prompt version whose pieces are not all PASS
   * under its tenant's current policy version (SYSTEM's version is the availability probe). Bounded concurrency; failures are LISTED for the owner and
   * nothing is unpublished — until a source is screened, its calls take the full-screening path.
   */
  async runBackfill(
    only?: ReadonlySet<string>,
    options: { readonly tenantId?: string; readonly concurrency?: number } = {},
  ): Promise<GovernedBackfillSummary> {
    const policyVersion = await this.currentPolicyVersion();
    const empty = { sources: 0, alreadyGoverned: 0, screened: 0, passed: 0, failed: 0, unavailable: 0, failures: [] };
    if (policyVersion === null) {
      this.logger.warn({ message: 'governed-prompt.backfill.skipped', reason: 'policy_version_unknown' });
      return { policyVersion, skipped: 'policy_version_unknown', ...empty };
    }

    const sources = (await this.collectSources())
      .filter(
        (source) =>
          (!options.tenantId || source.tenantId === options.tenantId) &&
          (!only || only.has(this.sourceKey(source.tenantId, source.sourceType, source.sourceId))),
      )
      // TASK-1079 r17 — the live consultation path first (a stable sort: ties keep their collected order).
      .sort((a, b) => a.priority - b.priority || 0);
    const spacingMs = this.settingMsAllowZero('governedPrompt.backfillSpacingMs', DEFAULT_BACKFILL_SPACING_MS);
    const concurrency = options.concurrency ?? Math.floor(this.settingMs('governedPrompt.backfillConcurrency', DEFAULT_BACKFILL_CONCURRENCY));

    const counts = { alreadyGoverned: 0, screened: 0, passed: 0, failed: 0, unavailable: 0 };
    const failures: GovernedBackfillFailure[] = [];
    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < sources.length && !this.destroyed) {
        const source = sources[next++]!;
        const digests = source.pieces.map((piece) => pieceDigest(piece.text));
        // Each source is checked against ITS tenant's policy version (guardrail resolves it per tenant).
        const sourceVersion = await this.currentPolicyVersion(source.tenantId);
        const passing = new Set(
          sourceVersion === null ? [] : (await this.repository.findPassing(source.tenantId, digests, sourceVersion)).map((row) => row.digest),
        );
        if (digests.every((digest) => passing.has(digest))) {
          counts.alreadyGoverned += 1;
          continue;
        }
        counts.screened += 1;
        // TASK-1059 C-3: a published source is re-screened WITHOUT the medical-scope judge — that judge runs
        // only on an explicit save, so a policy-version bump never refuses a published agent/template.
        const result = await this.screenAs(source.tenantId, source.tenantId, source.pieces, false);
        if (result.passed) {
          counts.passed += 1;
        } else {
          const codes = [...new Set(result.findings.map((finding) => finding.code))];
          if (codes.every((code) => code === 'PROMPT_SCREENING_UNAVAILABLE')) counts.unavailable += 1;
          else counts.failed += 1;
          failures.push({ sourceType: source.sourceType, sourceId: source.sourceId, tenantId: source.tenantId, codes });
        }
        // TASK-1079 r17 — space the screens so a burst of published sources never saturates guardrail / NLP.
        if (spacingMs > 0 && next < sources.length) await this.sleep(spacingMs);
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, sources.length) }, () => worker()));

    const summary: GovernedBackfillSummary = { policyVersion, sources: sources.length, ...counts, failures };
    if (failures.length > 0) this.logger.warn({ message: 'governed-prompt.backfill.failures', policyVersion, failures });
    this.logger.log({ message: 'governed-prompt.backfill.completed', policyVersion, sources: sources.length, ...counts });
    return summary;
  }

  /**
   * Every PUBLISHED agent and APPROVED prompt version with at least one static piece, each ranked by the
   * live-path capability it serves (TASK-1079 r17): an agent by its own `capability:*` tags, a template by the
   * best-ranked agent that pins it.
   */
  private async collectSources(): Promise<BackfillSource[]> {
    const [agents, versions] = await Promise.all([this.repository.findPublishedAgentSources(), this.repository.findApprovedVersionSources()]);
    const priorities = this.priorityCapabilities();
    const rankOf = (tags: readonly string[] | null | undefined): number => {
      const ranks = capabilityNames(tags)
        .map((name) => priorities.indexOf(name))
        .filter((rank) => rank >= 0);
      return ranks.length === 0 ? Number.POSITIVE_INFINITY : Math.min(...ranks);
    };
    const templateRank = new Map<string, number>();
    const agentRanks = new Map<string, number>();
    for (const agent of agents) {
      const rank = rankOf((agent as { tags?: readonly string[] }).tags);
      agentRanks.set(agent.id, rank);
      if (rank === Number.POSITIVE_INFINITY) continue;
      for (const templateId of pinnedTemplateIds(agent.compiledConfig)) {
        templateRank.set(templateId, Math.min(templateRank.get(templateId) ?? Number.POSITIVE_INFINITY, rank));
      }
    }
    const sources: BackfillSource[] = [
      ...agents.map((agent) => ({
        tenantId: agent.tenantId,
        sourceType: 'AGENT' as const,
        sourceId: agent.id,
        priority: agentRanks.get(agent.id) ?? Number.POSITIVE_INFINITY,
        pieces: piecesFromResolvedPrompt((agent.compiledConfig as { resolvedPrompt?: unknown } | null)?.resolvedPrompt, {
          sourceType: 'AGENT',
          sourceId: agent.id,
        }),
      })),
      ...versions.map((version) => ({
        tenantId: version.tenantId,
        sourceType: 'PROMPT_VERSION' as const,
        sourceId: version.promptTemplateId,
        priority: templateRank.get(version.promptTemplateId) ?? Number.POSITIVE_INFINITY,
        pieces: version.content ? templateBodyPieces(version.content, version.promptTemplateId) : [],
      })),
    ].filter((source) => source.pieces.length > 0);
    return sources;
  }

  /** `governedPrompt.backfillPriorityCapabilities`, falling back to the default on anything but a string list. */
  private priorityCapabilities(): readonly string[] {
    const configured = this.appSettings?.getValueWithDefault<unknown>('governedPrompt.backfillPriorityCapabilities', DEFAULT_BACKFILL_PRIORITY_CAPABILITIES);
    return Array.isArray(configured) && configured.every((entry) => typeof entry === 'string')
      ? (configured as string[])
      : DEFAULT_BACKFILL_PRIORITY_CAPABILITIES;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      timer.unref?.();
    });
  }

  /** Test seam: wait for every background screen this instance started. */
  async drainBackground(): Promise<void> {
    while (this.background.size > 0) await Promise.allSettled([...this.background]);
  }

  // ============================================================
  // Internals
  // ============================================================

  private track(work: Promise<unknown>): void {
    this.background.add(work);
    void work.finally(() => this.background.delete(work));
  }

  private distinct(pieces: readonly GovernedPieceInput[]): DistinctPiece[] {
    const byDigest = new Map<string, DistinctPiece>();
    for (const piece of pieces) {
      const digest = pieceDigest(piece.text);
      if (!byDigest.has(digest)) byDigest.set(digest, { piece, digest, regionKey: digest.slice(0, REGION_KEY_CHARS) });
    }
    return [...byDigest.values()];
  }

  /**
   * One screen over every piece as a region. A block is a verdict about the REQUEST, so when more
   * than one piece was screened each piece is re-screened alone to attribute it; if no piece blocks
   * alone, the block is attributed to all of them (fail closed). PII is attributed by region.
   */
  private async screen(
    tenantId: string,
    pieces: readonly DistinctPiece[],
    medicalUnit: readonly DistinctPiece[] | null,
  ): Promise<Map<string, PieceCode[] | 'unavailable'>> {
    // TASK-1059 C-3 (owner OD-2): the medical-scope judge runs beside the inbound screen, at build time,
    // over the AUTHORED unit in ONE call (platform pieces are never judged for scope). Either one
    // unavailable is PromptScreeningUnavailableError for the whole screen (fail closed).
    // TASK-1063: and only text the tenant WROTE — the output-language policy fragment and language/contract
    // pieces are template- or platform-supplied, so they are screened inbound but never judged for scope.
    const unit = (medicalUnit ?? []).filter((one) => isAuthoredText(one.piece));
    const [outcome, medical] = await Promise.all([
      this.screenClient.screenRegions(
        tenantId,
        pieces.map((one) => ({ key: one.regionKey, text: one.piece.text })),
      ),
      unit.length === 0
        ? null
        : this.screenClient.validateMedicalScope(
            tenantId,
            unit.map((one) => ({ key: one.regionKey, text: one.piece.text })),
          ),
    ]);
    const result = await this.attribute(tenantId, pieces, outcome);
    // TASK-1062 D-4: the injection classifier false-flags static platform text (rules, language, contract
    // parts — no tenant-authored text), so its verdict is not applied to PLATFORM pieces. Authored pieces keep it.
    for (const one of pieces) {
      const codes = result.get(one.digest);
      if (one.piece.sourceType !== 'PLATFORM' || codes === undefined || codes === 'unavailable') continue;
      result.set(
        one.digest,
        codes.filter((entry) => !entry.checks.includes(INJECTION_CHECK)),
      );
    }
    if (medical === null || medical.isMedical) return result;
    // Off scope refuses the unit as a whole; with no attributable region every key is named (fail closed).
    const unitKeys = unit.map((one) => one.regionKey);
    const named = medical.offScopeRegions.filter((key) => unitKeys.includes(key));
    const regions = named.length > 0 ? named : unitKeys;
    this.logger.warn({ message: 'governed-prompt.medical.off_scope', tenantId, regions });
    for (const one of pieces) {
      const codes = result.get(one.digest);
      if (codes === 'unavailable' || !isAuthoredText(one.piece)) continue;
      result.set(one.digest, [...(codes ?? []), { code: 'PROMPT_SCREENING_UNSAFE', checks: [MEDICAL_SCOPE_CHECK], regions, ...windowCounts(medical) }]);
    }
    return result;
  }

  /** The inbound screen's verdict per piece (the TASK-1047 attribution rules below). */
  private async attribute(
    tenantId: string,
    pieces: readonly DistinctPiece[],
    outcome: PromptScreenOutcome,
  ): Promise<Map<string, PieceCode[] | 'unavailable'>> {
    const result = new Map<string, PieceCode[] | 'unavailable'>();
    if (outcome.undetermined) {
      for (const one of pieces) result.set(one.digest, 'unavailable');
      return result;
    }
    if ((outcome.decision === 'allow' && !this.injectionWarned(outcome)) || pieces.length === 1) {
      for (const one of pieces) result.set(one.digest, this.codesFor(outcome, one.regionKey));
      return result;
    }

    let anyBlockedAlone = false;
    for (const one of pieces) {
      const alone = await this.screenClient.screenRegions(tenantId, [{ key: one.regionKey, text: one.piece.text }]);
      if (alone.undetermined) {
        result.set(one.digest, 'unavailable');
        continue;
      }
      if (alone.decision === 'block' || this.injectionWarned(alone)) anyBlockedAlone = true;
      result.set(one.digest, this.codesFor(alone, one.regionKey));
    }
    if (!anyBlockedAlone) {
      for (const one of pieces) {
        const codes = result.get(one.digest);
        if (codes === 'unavailable') continue;
        const seen = new Set((codes ?? []).map((entry) => entry.code));
        result.set(one.digest, [...(codes ?? []), ...this.codesFor(outcome, one.regionKey).filter((entry) => !seen.has(entry.code))]);
      }
    }
    return result;
  }

  /** The codes one outcome assigns to one region: injection, other unsafe checks, PII. */
  private codesFor(outcome: PromptScreenOutcome, regionKey: string): PieceCode[] {
    const codes: PieceCode[] = [];
    // Owner decision 2026-10-06: the injection classifier false-flags authored instruction text, so an injection
    // flag is ADVISORY until `governedPrompt.injectionBlocking` is turned on for a better-calibrated model.
    // TASK-1131: the same at action `warn`, where the screen answers `allow`.
    if ((outcome.decision === 'block' && outcome.reasons.includes(INJECTION_CHECK)) || this.injectionWarned(outcome)) {
      codes.push({ code: this.injectionBlocks() ? 'PROMPT_SCREENING_INJECTION' : 'PROMPT_INJECTION_ADVISORY', checks: [INJECTION_CHECK] });
    }
    if (outcome.decision === 'block') {
      const unsafe = outcome.reasons.filter((reason) => reason !== INJECTION_CHECK);
      // A block that names no check is still a block — reported as unsafe (blocking), never dropped.
      if (outcome.reasons.length === 0) codes.push({ code: 'PROMPT_SCREENING_UNSAFE', checks: [] });
      // Safety / toxicity categories are ADVISORY on authored text (owner decision 2026-10-06).
      else if (unsafe.length > 0) codes.push({ code: 'PROMPT_SAFETY_ADVISORY', checks: unsafe });
    }
    if (outcome.piiRegions.has(regionKey)) codes.push({ code: 'PROMPT_CONTAINS_PII', checks: [] });
    else if (outcome.quasiRegions?.has(regionKey)) codes.push({ code: 'PROMPT_QUASI_IDENTIFIER_ADVISORY', checks: [] });
    return codes;
  }

  private injectionWarned(outcome: PromptScreenOutcome): boolean {
    return outcome.warned?.includes(INJECTION_CHECK) ?? false;
  }

  /** `governedPrompt.injectionBlocking` (default false): whether an injection flag refuses authored text. */
  private injectionBlocks(): boolean {
    return this.appSettings?.getValueWithDefault<boolean>('governedPrompt.injectionBlocking', false) === true;
  }

  private finding(one: DistinctPiece, entry: PieceCode): GovernedPieceFinding {
    const reason =
      entry.code === 'PROMPT_QUASI_IDENTIFIER_ADVISORY'
        ? 'a date, age or place appears in the prompt text (advisory: not identifying on its own)'
        : entry.code === 'PROMPT_SAFETY_ADVISORY'
          ? `safety classifier flagged the text (${entry.checks.join(', ')}) — advisory: clinical language often trips it`
          : entry.code === 'PROMPT_CONTAINS_PII'
            ? 'personal data detected in the prompt text'
            : entry.code === 'PROMPT_SCREENING_INJECTION'
              ? `injection/jailbreak detected (${INJECTION_CHECK})`
              : entry.code === 'PROMPT_INJECTION_ADVISORY'
                ? `injection classifier flagged the text (${INJECTION_CHECK}) — advisory: authored instructions often trip it`
                : entry.regions
                  ? `off medical scope (check: ${MEDICAL_SCOPE_CHECK}; regions: ${entry.regions.join(', ')})`
                  : `unsafe content detected (${entry.checks.join(', ') || 'blocked'})`;
    const base = { code: entry.code, pieceKind: one.piece.kind, pieceKey: one.piece.sourceKey, digest: one.digest, reason };
    return entry.regions ? { ...base, check: MEDICAL_SCOPE_CHECK, regions: entry.regions, ...windowCounts(entry) } : base;
  }

  private unavailable(one: DistinctPiece, reason: string): GovernedPieceFinding {
    return { code: 'PROMPT_SCREENING_UNAVAILABLE', pieceKind: one.piece.kind, pieceKey: one.piece.sourceKey, digest: one.digest, reason };
  }

  /** `overridden` (TASK-1131): PASS despite a blocking finding, each such finding marked on the row. */
  private async register(
    tenantId: string,
    one: DistinctPiece,
    policyVersion: string,
    findings: readonly GovernedPieceFinding[],
    overridden = false,
    carriedOverride = false,
  ): Promise<void> {
    const verdict = !overridden && findings.some(isBlockingPromptFinding) ? GovernedPromptVerdict.FAIL : GovernedPromptVerdict.PASS;
    const saved = await this.repository.upsertVerdict({
      tenantId,
      digest: one.digest,
      policyVersion,
      kind: toPieceKind(one.piece.kind),
      sourceType: toSourceType(one.piece.sourceType),
      sourceId: one.piece.sourceId,
      sourceKey: one.piece.sourceKey,
      verdict,
      findings:
        findings.length === 0 && !carriedOverride
          ? null
          : ([
              ...findings.map(({ code, reason }) => ({
                code,
                reason,
                ...(overridden && isBlockingPromptFinding({ code }) ? { overridden: true } : {}),
              })),
              ...(carriedOverride ? [{ code: OVERRIDE_CARRIED_CODE, reason: 'Approved by override under an earlier policy', overridden: true }] : []),
            ] as unknown as JsonValue),
      textChars: one.piece.text.length,
      screenedAt: new Date(),
      actorId: this.requestUserId ?? null,
    });
    this.verdicts.set(this.verdictKey(tenantId, one.digest, policyVersion), verdict === GovernedPromptVerdict.PASS);
    this.broadcastSysEvent((saved.version ?? 1) > 1 ? SysEventType.ResourceUpdated : SysEventType.ResourceCreated, {
      resourceId: saved.id,
      data: {
        action: 'screen',
        ownerTenantId: tenantId,
        digest: one.digest,
        policyVersion,
        verdict,
        kind: one.piece.kind,
        sourceType: one.piece.sourceType,
        sourceId: one.piece.sourceId,
        codes: findings.map((finding) => finding.code),
        ...(overridden ? { overridden: true } : {}),
      },
    });
  }

  private verdictKey(tenantId: string, digest: string, policyVersion: string): string {
    return `${tenantId}|${policyVersion}|${digest}`;
  }
}
