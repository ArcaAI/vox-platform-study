import { ILoggingService, IOriginRegistry, TenantSettingsService } from '@arcaai/applications';
import { Inject, Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { isOriginEnforcementEnabled, setOriginEnforcementResolver, setOriginRegistryResolver } from '../../cors.config';

/**
 * Applies the PRE-BOOTSTRAP platform knobs whose readers exist before the Nest
 * module graph does: the `logLevel` / `logLevels` GlobalSettings, the CORS
 * origin registry resolver, and the `origin.enforcementEnabled`
 * switch that decides whether that registry is consulted at all. They are
 * not the same KIND of knob — `logLevel` and `origin.enforcementEnabled` are
 * `GlobalSetting`-backed values (the first with an env bootstrap default, the
 * second with none — its descriptor default IS the platform posture), while the
 * CORS ALLOW-LIST has no knob and no env fallback at all, only the
 * `TenantAllowedOrigin`-backed registry described below.
 *
 * WHY A BINDER AND NOT A PLAIN READ. Both are consumed before the Nest module
 * graph exists: `LOG_LEVEL` seeds the Nest logger inside `NestFactory.create()`,
 * and `getCorsOrigins()` is chosen in `main.ts`. Neither reader can inject a
 * provider, so this binder takes over the moment the graph is up:
 *
 *   • log level  — pushed into `ILoggingService.setLevel`, so raising verbosity
 *     during an incident is a settings write, not a redeploy;
 *   • CORS       — the allow-list is consulted inside the per-request origin
 *     callback, so installing a resolver is enough to make the DB value live.
 *
 * It re-applies on `app-settings.cache-refreshed`, which `AppSettingsService`
 * emits after every refresh — including the one driven by the
 * `app-settings:invalidate` fan-out lane G proved end to end. Propagation is
 * therefore push, not poll (L4).
 *
 * Both dependencies are `@Optional()` so a graph that wires neither still
 * boots — `logLevel` on its env-seeded default, CORS denying every browser
 * origin until a registry is wired (see `installOriginRegistryResolver`).
 */
@Injectable()
export class PlatformKnobsBinder implements OnModuleInit {
  private readonly logger = new Logger(PlatformKnobsBinder.name);

  /**
   * The level last HANDED to the logger (valid or not), so a no-op refresh
   * neither logs nor re-sends an invalid value the logger already warned about.
   */
  private appliedLogLevel: string | null = null;

  /** The `logLevels` map last handed over, compared as JSON. */
  private appliedLoggerLevels: string | null = null;

  /**
   * The origin-enforcement posture last ANNOUNCED, so a refresh that changed
   * nothing does not re-log. Same no-op suppression as `appliedLogLevel` above,
   * and `null` ("never announced") is deliberately distinct from `false`
   * ("announced as disabled") — the first resolution must always produce a line.
   */
  private loggedOriginEnforcement: boolean | null = null;

  constructor(
    @Optional() private readonly tenantSettings?: TenantSettingsService,
    @Optional() @Inject(ILoggingService) private readonly loggingService?: ILoggingService,
    @Optional() @Inject(IOriginRegistry) private readonly originRegistry?: IOriginRegistry,
  ) {}

  onModuleInit(): void {
    this.installOriginRegistryResolver();
    this.installOriginEnforcementResolver();

    if (!this.tenantSettings) {
      this.logger.debug('No settings resolver wired — platform knobs stay on their env bootstrap values');
      return;
    }
    this.applyLogLevel();
  }

  /**
   * Hand the origin REGISTRY to the pre-bootstrap CORS code.
   *
   * This replaces the `corsAllowedOrigins` string resolver
   * installed here. Allowed origins are `TenantAllowedOrigin` rows now, so the
   * lazily-resolved thing is the reverse index rather than a comma-separated
   * setting. There is no env-var fallback of any kind any more
   * retired `CORS_ALLOWED_ORIGINS` outright (owner directive: no env var
   * ever controls the CORS allow-list). `cors.config.ts` now DENIES whenever
   * this resolver reports `null`.
   *
   * WHY THE EMPTY INDEX IS STILL REPORTED AS `null` RATHER THAN THE (EMPTY)
   * REGISTRY ITSELF. Functionally the two are equivalent post- — an
   * empty registry's `has()` would answer `false` for every origin anyway, so
   * either encoding DENIES. The collapse is kept purely for DIAGNOSTICS: it
   * gives `cors.config.ts` a way to log a DISTINCT, greppable reason
   * (`origin_registry_unavailable`) when NOTHING is loaded platform-wide —
   * the systemic "check the database" signal — instead of the same
   * `origin_registry_miss` an ordinary single-origin refusal produces. That
   * distinction matters because `OriginRegistryService.refresh()` deliberately
   * does NOT throw when the database is unreachable — it keeps its previous
   * index, which at boot is empty — so a real outage and a merely-unseeded
   * table both present as `size() === 0` and both want the loud, systemic log
   * line rather than being logged as though each origin were individually and
   * legitimately refused. Once even one row exists, the registry is handed
   * over directly and a miss is an ordinary `origin_registry_miss`.
   *
   * Resolution is lazy (per request), so installing the accessor once is
   * enough — a row added later is picked up on the registry's next refresh
   * with no restart and no re-install here.
   */
  private installOriginRegistryResolver(): void {
    if (!this.originRegistry) {
      this.logger.warn('No origin registry wired — CORS denies every browser origin (§4A.1: no env-var fallback)');
      return;
    }
    const registry = this.originRegistry;
    setOriginRegistryResolver(() => (registry.size() > 0 ? registry : null));
  }

  /**
   * Hand the `origin.enforcementEnabled` switch to the
   * pre-bootstrap CORS code.
   *
   * Resolved EXACTLY like `logLevel`: through `TenantSettingsService` against
   * the platform lane, and LAZILY — the closure re-reads on every call rather
   * than capturing a value here. Two reasons, both of which have silent failure
   * modes:
   *
   *   • a value captured at init would freeze the switch at whatever the
   *     settings cache held at boot, so an operator's write would appear to do
   * nothing until the next restart — the L1 anti-pattern this whole
   *     settings tier exists to avoid;
   *   • unlike `logLevel`, there is nothing to "apply" on a refresh — the value
   *     is consulted inside the per-request origin decision — so this is
   *     installed ONCE and deliberately not re-run from
   *     `onSettingsRefreshed()`.
   *
   * With no settings service wired, no resolver is installed and
   * `isOriginEnforcementEnabled()` answers `false`: enforcement stays OFF. That
   * is NO LONGER the platform default — made the descriptor
   * default `true` — it is the fallback for a process that has no way to read
   * the switch at all, and refusing every browser origin on the strength of a
   * value nobody could read is the wrong direction. What prevents a lock-out
   * under the new default is the bootstrap migration guaranteeing the SYSTEM
   * loopback rows (`20260808160000_task_641_bootstrap_loopback_origins`, H-2),
   * not a permissive fallback here. `resolvePlatform` throwing is handled in
   * `isOriginEnforcementEnabled` too (it never fails INTO enforcement), so this
   * method has nothing to catch.
   */
  private installOriginEnforcementResolver(): void {
    if (!this.tenantSettings) {
      // Definitive, and knowable right now: with no settings service there is
      // no resolver to install, no `app-settings.cache-refreshed` will ever
      // fire, and `isOriginEnforcementEnabled()` answers false forever. So this
      // is the one path that announces the posture at init — announcing it here
      // is not a guess, it is the final answer.
      this.reportOriginEnforcementPosture();
      return;
    }
    const settings = this.tenantSettings;
    setOriginEnforcementResolver(() => settings.resolvePlatform<boolean>('origin.enforcementEnabled').value === true);
  }

  /**
   * ANNOUNCE the effective origin-enforcement posture — Deliverable 4: an
   * operator must never have to read the database to discover the platform is
   * permissive.
   *
   * WHY THIS LIVES HERE AND NOT IN `bootstrap()`. It used to be a one-shot
   * reading taken in `main.ts` right after `NestFactory.create()`. At that
   * instant the AppSettings cache is not warm, so `resolvePlatform` answers with
   * the descriptor default — and a gateway with `origin.enforcementEnabled =
   * true` in the database announced "ENFORCEMENT IS DISABLED" at boot, then
   * correctly refused an unregistered origin seconds later. The behaviour was
   * never wrong (the resolver is lazy, so every REQUEST saw the true value);
   * only the announcement was, which is worse than silence — it is a signal that
   * lies about a security posture, in a ticket whose lesson is exactly that.
   *
   * Driven by `app-settings.cache-refreshed` because that event is emitted by
   * `AppSettingsService.cacheAppSettings()` — including the INITIAL warm — so it
   * is the earliest moment the value is trustworthy. Announcing on CHANGE rather
   * than once means the line stays true for the life of the process: an operator
   * flipping the switch gets a fresh line with no restart and no polling.
   *
   * Both directions are `warn`. A security-posture TRANSITION is worth an
   * operator's attention either way, and change-gating means this fires at most
   * twice in a normal process lifetime — it cannot become background noise.
   * `isOriginEnforcementEnabled()` is the same accessor the three enforcement
   * points read, so the announcement cannot disagree with the behaviour.
   */
  private reportOriginEnforcementPosture(): void {
    const enabled = isOriginEnforcementEnabled();
    if (enabled === this.loggedOriginEnforcement) return;
    this.loggedOriginEnforcement = enabled;

    if (enabled) {
      this.logger.warn({
        message:
          'ORIGIN ENFORCEMENT IS ENABLED — browser origins must be registered as TenantAllowedOrigin rows; unregistered origins are refused (grep `origin_registry_miss`), and a cross-tenant origin binding returns 404.',
        setting: 'origin.enforcementEnabled',
        originEnforcement: 'enabled',
      });
      return;
    }

    this.logger.warn({
      message:
        'ORIGIN ENFORCEMENT IS DISABLED — every origin is admitted for every tenant (including SYSTEM/GLOBAL). ' +
        'The TenantAllowedOrigin allow-list, the origin↔tenant binding guard and the WebSocket CSWSH check are all dormant. ' +
        'Authentication and tenancy are the only controls in force. Set `origin.enforcementEnabled` to true to enforce (no redeploy needed).',
      setting: 'origin.enforcementEnabled',
      originEnforcement: 'DISABLED',
    });
  }

  /** Re-apply after every settings-cache refresh (local write or peer invalidation). */
  @OnEvent('app-settings.cache-refreshed')
  onSettingsRefreshed(): void {
    this.applyLogLevel();
    this.reportOriginEnforcementPosture();
  }

  /**
   * Push `logLevel` and `logLevels` into the logger (TASK-1180 TS-1).
   *
   * The logger validates: an invalid level keeps the previous one and writes
   * ONE warn. The binder records what it handed over either way, so the same
   * invalid value is not re-sent (and re-warned) on every settings refresh.
   */
  private applyLogLevel(): void {
    if (!this.tenantSettings || !this.loggingService) return;
    try {
      const resolved = this.tenantSettings.resolvePlatform<unknown>('logLevel').value;
      if (typeof resolved === 'string' && resolved !== this.appliedLogLevel) {
        this.appliedLogLevel = resolved;
        if (this.loggingService.setLevel(resolved)) {
          // Operator question: which level is the gateway running at now, and since when?
          this.logger.log({ message: 'Applied platform log level from settings', logLevel: resolved });
        }
      }

      const rawLevels = this.tenantSettings.resolvePlatform<unknown>('logLevels').value;
      const levels = rawLevels !== null && typeof rawLevels === 'object' && !Array.isArray(rawLevels) ? (rawLevels as Record<string, string>) : {};
      const key = JSON.stringify(levels);
      if (key !== this.appliedLoggerLevels) {
        this.appliedLoggerLevels = key;
        this.loggingService.setLoggerLevels(levels);
      }
    } catch (error) {
      // A knob binder must never be able to stop the gateway from serving.
      this.logger.warn({ message: 'Failed to apply platform log levels; keeping the current values', error });
    }
  }
}
