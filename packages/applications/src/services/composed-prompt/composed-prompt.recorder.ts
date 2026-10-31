/**
 * Records the composed messages an LLM call was sent — the OD-9 incident record.
 *
 * ONE helper for every writer: the gateway's text call sites (through
 * `TextRequestEnrichmentService.applyEgressSafety`, which every gateway → TEXT call runs) and the
 * harness's `POST internal/composed-prompts`.
 *
 * A record must never fail or slow the text call it describes, so `record()` is FIRE-AND-FORGET:
 * the write is scheduled on the next turn (`setImmediate`), runs behind a caught promise, and is
 * DROPPED — not queued — once too many writes are already in flight. Without a Transit-capable
 * secrets provider nothing is written: both messages carry PHI and there is no plaintext column.
 */
import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ClsService } from 'nestjs-cls';
import {
  ComposedPromptRecordEntityMapper,
  ComposedPromptRecordFactory,
  ComposedPromptRecordRepository,
  ResourceType,
  SysEventType,
  type ComposedPromptRecordEntity,
} from '@arcaai/domains';
import { BaseService } from '../../common/base.service';
import { IActiveUserContext } from '../../interfaces';
import { SecretsService } from '../baseServices/_meta/secrets/SecretsService';
import type { ComposedPromptLocality } from './dto/composed-prompt.dto';

export interface ComposedPromptRecordInput {
  /**
   * TASK-1114 — the id to store the record under, chosen by the caller (the harness pre-allocates
   * it; a gateway agent run sets it in CLS, {@link COMPOSED_PROMPT_ID_CLS_KEY}). A record that
   * already has it in the tenant is left alone. Absent ⇒ a fresh id.
   */
  id?: string | null;
  tenantId: string;
  consultationId?: string | null;
  agentSlug?: string | null;
  phase: string;
  provider: string;
  locality: ComposedPromptLocality;
  system: string;
  user: string;
  /**
   * TASK-1061 — the fingerprint of the approved-note exemplar set attached to this prompt, if any.
   * Absent ⇒ none was attached, and the record SAYS so (`null`), so an audit proves it without a
   * decrypt. Since OD-1 only a final-note finalizer may ever attach one.
   */
  exemplarSetVersion?: string | null;
  /** How many exemplars that set held. Ignored without {@link exemplarSetVersion}. */
  exemplarCount?: number;
}

/**
 * TASK-1114 — the CLS key a gateway agent run sets around ONE invocation: the id the record of
 * that invocation's composed prompt is stored under, so the run's `prompt.composed` /
 * `model.response` events can name it (AC-6). An explicit {@link ComposedPromptRecordInput.id} wins.
 */
export const COMPOSED_PROMPT_ID_CLS_KEY = 'composedPromptId';

/**
 * TASK-1114 — the CLS key of the run's observer: called synchronously, once per accepted record,
 * with the id and the SIZES of what was composed — never the messages. It is how an agent run learns
 * at egress time that a prompt was composed (its `prompt.composed` event). A throw is swallowed.
 */
export const COMPOSED_PROMPT_OBSERVER_CLS_KEY = 'composedPromptObserver';

/** What {@link COMPOSED_PROMPT_OBSERVER_CLS_KEY}'s observer is told: ids and sizes only. */
export interface ComposedPromptObservation {
  id: string;
  provider: string;
  locality: ComposedPromptLocality;
  phase: string;
  systemChars: number;
  userChars: number;
}

export type ComposedPromptObserver = (observation: ComposedPromptObservation) => void;

/** Writes allowed in flight at once; beyond it a record is dropped rather than queued. */
export const COMPOSED_PROMPT_MAX_IN_FLIGHT = 32;

/** SHA-256 (hex) of the plaintext `system + "\n\n" + user` — matches two identical prompts without a decrypt. */
export function composedPromptDigest(system: string, user: string): string {
  return createHash('sha256').update(`${system}\n\n${user}`, 'utf8').digest('hex');
}

@Injectable()
export class ComposedPromptRecorder extends BaseService {
  private readonly logger = new Logger(ComposedPromptRecorder.name);
  private inFlight = 0;

  constructor(
    private readonly repository: ComposedPromptRecordRepository,
    protected override readonly eventEmitter: EventEmitter2,
    protected override readonly clsService: ClsService<IActiveUserContext>,
    @Optional() @Inject(SecretsService) private readonly secretsService?: SecretsService,
  ) {
    super(eventEmitter, clsService, ResourceType.ComposedPromptRecord);
  }

  /** Schedule a record. Never throws, never awaits the write. */
  record(input: ComposedPromptRecordInput): void {
    if (this.inFlight >= COMPOSED_PROMPT_MAX_IN_FLIGHT) {
      this.logger.warn({ message: 'Composed-prompt record dropped: too many writes in flight', phase: input.phase });
      return;
    }
    // TASK-1114 — the id is fixed NOW, in the call's own context: the background write must not
    // pick up whatever the context holds by the time it runs.
    const id = input.id || this.clsString(COMPOSED_PROMPT_ID_CLS_KEY);
    const scheduled: ComposedPromptRecordInput = id ? { ...input, id } : input;
    if (id && this.secretsService) this.notifyObserver(scheduled, id);
    this.inFlight += 1;
    setImmediate(() => {
      void this.write(scheduled)
        .catch((error) =>
          // Never the messages — only that this call has no incident record.
          this.logger.warn({
            message: 'Composed-prompt record write failed',
            phase: input.phase,
            error: error instanceof Error ? error.name : 'unknown',
          }),
        )
        .finally(() => {
          this.inFlight -= 1;
        });
    });
  }

  /**
   * Encrypt and persist one record, in the record's own tenant. Answers `null` (and writes
   * nothing) when no Transit-capable secrets provider is wired.
   */
  async write(input: ComposedPromptRecordInput): Promise<ComposedPromptRecordEntity | null> {
    const secretsService = this.secretsService;
    if (!secretsService) return null;
    const id = input.id || null;
    return this.clsService.run({ ifNested: 'inherit' }, async () => {
      this.clsService.set('tenantId', input.tenantId);
      // TASK-1114 — idempotent on a caller-chosen id: a repeat (a retried POST, a second call of one
      // invocation) leaves the first record as it is.
      if (id && (await this.repository.findByIdOrNull(id))) return null;
      try {
        return await this.persist(input, secretsService, id);
      } catch (error) {
        if (id && isUniqueViolation(error)) return null; // lost a race to the same id: still a no-op
        throw error;
      }
    });
  }

  private async persist(input: ComposedPromptRecordInput, secretsService: SecretsService, id: string | null): Promise<ComposedPromptRecordEntity> {
    const [system, user] = await Promise.all([
      this.repository.encryptText(secretsService, input.system),
      this.repository.encryptText(secretsService, input.user),
    ]);
    const created = ComposedPromptRecordFactory.CreateComposedPromptRecord({
      tenantId: input.tenantId,
      consultationId: input.consultationId ?? null,
      agentSlug: input.agentSlug ?? null,
      phase: input.phase,
      provider: input.provider,
      locality: input.locality,
      systemCiphertext: system.ciphertext,
      userCiphertext: user.ciphertext,
      keyVersion: system.keyVersion ?? user.keyVersion,
      sha256: composedPromptDigest(input.system, input.user),
    });
    const entity = id ? withId(created, id) : created;
    const exemplarSetVersion = input.exemplarSetVersion || null;
    const exemplarCount = exemplarSetVersion ? (input.exemplarCount ?? 0) : 0;
    const saved = await this.repository.create(entity);
    // Metadata only on the event: the messages are PHI and stay in the ciphertext columns.
    // `exemplarSetVersion` is stated on EVERY record — `null` is the audit's proof that no
    // approved-note exemplar set reached this prompt (TASK-1061).
    this.broadcastSysEvent(SysEventType.ResourceCreated, {
      resourceId: saved.id,
      data: {
        phase: input.phase,
        provider: input.provider,
        locality: input.locality,
        consultationId: input.consultationId ?? null,
        exemplarSetVersion,
        exemplarCount,
      },
    });
    if (exemplarSetVersion) {
      // Ids and the set fingerprint only — never an exemplar's text.
      this.logger.log({
        message: 'prompt.exemplars.attached',
        phase: input.phase,
        consultationId: input.consultationId ?? null,
        setVersion: exemplarSetVersion,
        count: exemplarCount,
      });
    }
    return saved;
  }

  private clsString(key: string): string | null {
    const value = (this.clsService as unknown as { get(key: string): unknown }).get(key);
    return typeof value === 'string' && value.length > 0 ? value : null;
  }

  /** Tell the agent run (if one is listening) what was composed — sizes and ids only. Never throws. */
  private notifyObserver(input: ComposedPromptRecordInput, id: string): void {
    const observer = (this.clsService as unknown as { get(key: string): unknown }).get(COMPOSED_PROMPT_OBSERVER_CLS_KEY);
    if (typeof observer !== 'function') return;
    try {
      (observer as ComposedPromptObserver)({
        id,
        provider: input.provider,
        locality: input.locality,
        phase: input.phase,
        systemChars: input.system.length,
        userChars: input.user.length,
      });
    } catch (error) {
      this.logger.warn({ message: 'Composed-prompt observer failed', phase: input.phase, error: error instanceof Error ? error.name : 'unknown' });
    }
  }
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2002';
}

/**
 * The factory always mints a fresh id; a caller-chosen one is applied through the entity's own
 * mapper (persistence shape → entity), never by constructing the entity here.
 * Follow-up: `CreateComposedPromptRecordProps.id?` in the generated factory would make this direct.
 */
function withId(entity: ComposedPromptRecordEntity, id: string): ComposedPromptRecordEntity {
  const mapper = ComposedPromptRecordEntityMapper.getInstance();
  return mapper.toDomainEntity({ ...mapper.toPersistence(entity), id });
}
