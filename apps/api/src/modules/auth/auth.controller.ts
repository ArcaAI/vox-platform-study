import {
  ActionConfirmationService,
  CONSULTATION_LIVE_FORBIDDEN_CODE,
  CONSULTATION_LIVE_TICKET_NAMESPACE,
  CONSULTATION_LIVE_TRANSCRIPT_TICKET_NAMESPACE,
  ConsultationLiveAccessService,
  IActiveUserContext,
  IAppSettingsService,
  IAuthService,
  IJwtRevocationService,
  IRefreshTokenService,
  IUserDepartmentService,
  IUserRoleAssignmentService,
  IUserService,
  IWorkflowRunService,
  PolicyEngine,
  WorkflowRunTraceAccessService,
  SecretsService,
  AUTH_IMPERSONATION_MAX_SESSION_MINUTES_DEFAULT,
  AUTH_IMPERSONATION_MAX_SESSION_MINUTES_KEY,
  createJwt,
  DEFAULT_IMPERSONATION_REASON,
  // Password rotation surfaced at login() (warning-only).
  isPasswordExpired,
  isUuidIdentifier,
  resolveJwtSecret,
  resolvePasswordPolicy,
} from '@arcaai/applications';
import type { AppAbility } from '@arcaai/applications';
import {
  ConsultationRepository,
  EventTypes,
  JobQueue,
  ResourceStatusType,
  ResourceType,
  RoleRepository,
  SysEventType,
  TenantRepository,
  UserRepository,
  UserRoleAssignmentRepository,
} from '@arcaai/domains';
import { DataNotFoundException } from '@arcaai/exceptions';
import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  Logger,
  NotFoundException,
  Optional,
  Post,
  Request,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import * as bcrypt from 'bcryptjs';
import { randomBytes } from 'crypto';
import * as jwt from 'jsonwebtoken';
import { ClsService } from 'nestjs-cls';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { AgentRunService } from '../agent/agent-run.service';
import { getDnaJobStatus } from '../dna-writing-style/dna-writing-style-job-stream';
import { type StreamSessionBinding, StreamSessionTenantBindingService, streamSessionLookupFailure } from '../../common';
import { Authorize, Public, ForbidApiKey } from '../../decorators';
import {
  LoginRequest,
  LoginResponse,
  LoginUserResponse,
  LogoutResponse,
  MeResponse,
  ImpersonateRequest,
  ImpersonateResponse,
  ImpersonateUserResponse,
  RefreshTokenRequest,
  RefreshTokenResponse,
  RenewImpersonationRequest,
  RenewImpersonationResponse,
  RevokeImpersonationResponse,
  IssueStreamTicketRequest,
  IssueStreamTicketResponse,
} from './dto';
import { ImpersonationEvents, ImpersonationDeniedReason, ImpersonationEventPayload } from './impersonation-events';
import { StreamTicketService } from './stream-ticket.service';

// SUPER_ADMIN (formerly SUPER_ADMIN, renamed) is the single
// elevated role; the earlier, unrelated retired SUPER_ADMIN role
// stays retired under its own reserved id.
const SUPER_ADMIN_ROLE = 'SUPER_ADMIN';

// A previous class-wide `@Throttle({ default: { limit: 10,
// ttl: 60000 } })` lumped `/login()`, `/refresh`, `/me`, `/logout`,
// `/stream-ticket`, `/impersonate()`, and `/revoke-impersonation` into a single
// 10 req/min counter. The SDK polls `/me` + rotates `/refresh` more
// aggressively than that envelope allows, while `/login()` needs a tighter
// bound to defend against credential stuffing. The decorator now lives on
// each handler that needs a non-default limit; `/me`, `/logout`,
// `/stream-ticket`, and `/revoke-impersonation` ride the app-wide default
// throttler instead.
/** The forced-audit action code of an impersonation renewal (BUG-103). */
export const USER_IMPERSONATION_RENEWED = 'USER_IMPERSONATION_RENEWED';

interface ImpersonationClaims {
  id: string;
  tenantId: string;
  impersonatedBy?: string;
  /** Set on renewed tokens: when the impersonation began, in seconds. */
  impersonationStartedAt?: number;
  jti?: string;
  iat: number;
  exp: number;
}

@ApiTags('auth')
@Controller('auth')
// API-KEY-NOTE — REASONED EXEMPTION from policy A1 (JWT + API key on the
// business plane), recorded and policed by the boot audit
// `BUSINESS_PLANE_KEY_FORBIDDEN` (bootstrap/business-plane-apikey-exemptions-audit.ts).
// This is the credential-ISSUING plane: session lifecycle for interactive
// humans (login()/logout/me/refresh/impersonate()/stream-ticket). A credential
// that IS the authentication authenticating itself here is circular, and
// `/auth/stream-ticket` mints the single-use SSE/WS tickets the entire
// streaming posture rests on. JWT only.
@ForbidApiKey()
export class AuthController {
  private readonly logger = new Logger(AuthController.name);

  constructor(
    @Inject(IUserService) private readonly userService: IUserService,
    @Inject(IAuthService) private readonly authService: IAuthService,
    @Inject(IAppSettingsService) private readonly appSettingsService: IAppSettingsService,
    @Inject(IUserRoleAssignmentService) private readonly userRoleAssignmentService: IUserRoleAssignmentService,
    private readonly userRepository: UserRepository,
    private readonly userRoleAssignmentRepository: UserRoleAssignmentRepository,
    private readonly roleRepository: RoleRepository,
    private readonly tenantRepository: TenantRepository,
    private readonly clsService: ClsService<IActiveUserContext>,
    private readonly streamTicketService: StreamTicketService,
    @Inject(IJwtRevocationService) private readonly jwtRevocationService: IJwtRevocationService,
    @Inject(SecretsService) private readonly secretsService: SecretsService,
    @Inject(IRefreshTokenService) private readonly refreshTokenService: IRefreshTokenService,
    // Login enforces full membership (role + department);
    // this resolves the department half via a pre-auth baseClient lookup.
    @Inject(IUserDepartmentService) private readonly userDepartmentService: IUserDepartmentService,
    // Emits the explicit impersonation start/stop audit bracket.
    // EventEmitter2 is globally provided via EventEmitterModule (same source the
    // ImpersonationAuditInterceptor uses for the per-request rows).
    private readonly eventEmitter: EventEmitter2,
    // Mint-time tenant-ownership check for live-summary stream
    // tickets (defense-in-depth alongside the SSE route's @TenantOwnedResource).
    private readonly consultationRepository: ConsultationRepository,
    // Mint-time ownership check for `stt_session:*` tickets, resolved via the
    // gateway-side sessionId → { tenantId, userId } binding written at session
    // create (same instance the WS gateway and the DELETE-route interceptor
    // consult). Both halves are asserted: a live session belongs to one USER,
    // not to the tenant at large.
    private readonly streamSessionTenantBinding: StreamSessionTenantBindingService,
    // Mint-time tenant-ownership check for `workflow_run:<runId>` tickets.
    @Inject(IWorkflowRunService) private readonly workflowRunService: IWorkflowRunService,
    // Finding H-02 — mint-time ownership check for `dna_job:<jobId>` tickets.
    // The DNA job payload is the only record of who a generation belongs to
    // (there is no row until the worker finishes), so the queue itself is the
    // lookup surface, exactly as the SSE route's own gate uses it.
    // TS-optional + trailing so the existing positional unit fixtures keep
    // their arity; production DI always supplies it (AuthModule registers the
    // queue). An absent queue fails CLOSED below — it can never mean "allow".
    @InjectQueue(JobQueue.GenerateDnaReport) private readonly dnaQueue?: Queue,
    // Builds the caller's ability for the admin arm of the `dna_job:` mint —
    // see `assertDnaJobScopeOwnership` for why CLS cannot supply it here.
    // TS-optional + trailing for the same positional-fixture reason.
    private readonly policyEngine?: PolicyEngine,
    // TASK-1038 E2 (fix 2) — the admin trace's own audience check, applied at the
    // `workflow_run_trace:` mint. TS-optional + trailing for the positional fixtures; absent, the
    // namespace fails CLOSED (403) — it can never mean "allow".
    private readonly runTraceAccess?: WorkflowRunTraceAccessService,
    // TASK-1057 — the impersonation reason is the `impersonation.start` action confirmation (platform switch, off by default).
    // TS-optional + trailing for the positional fixtures; absent, impersonation fails CLOSED (503).
    private readonly confirmations?: ActionConfirmationService,
    // TASK-1114 — reaches `AgentRunService` (provided by `AgentModule`) so a `workflow_run_trace:`
    // mint also finds an AGENT run. TS-optional + trailing for the positional fixtures.
    @Optional() private readonly moduleRef?: ModuleRef,
    // TASK-1143 — the live monitor's audience check, applied at the `consultation_live:` mint.
    // TS-optional + trailing for the positional fixtures; absent, the namespace fails CLOSED (403).
    @Optional() private readonly consultationLiveAccess?: ConsultationLiveAccessService,
  ) {}

  /**
   * Resolve the JWT signing secret for the mint paths (login() / impersonate()
   * / refresh). Reads the boot-warmed sync cache first (the common case),
   * then falls back to an async provider fetch when that entry has aged out.
   *
   * `SecretsService.getSecretSync` is cache-only by design (no lazy re-fetch
   * on the sync hot path). The boot warmup seeds JWT_SECRET_KEY under the
   * default SECRETS_TTL_SEC (300s); once that window lapses the sync read
   * returns undefined and every sign-path 401s with "Authentication system
   * not configured" — even though JwtStrategy keeps verifying tokens fine
   * because it captured the secret once at construction. The async fallback
   * re-fetches from the provider (and refills the LRU), so the mint paths
   * survive TTL expiry without widening the secret's in-memory lifetime by
   * inflating the TTL. Returns undefined only when the provider genuinely
   * cannot supply the secret, preserving the fail-closed 401.
   */
  private async resolveJwtSecretKey(): Promise<string | undefined> {
    return resolveJwtSecret(this.secretsService);
  }

  @Post('login')
  // 5 req/min: tight bound vs credential stuffing.
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @Public()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'User login' })
  @ApiResponse({
    status: 200,
    description: 'Login successful',
    type: LoginResponse,
  })
  @ApiResponse({
    status: 401,
    description: 'Invalid credentials',
  })
  @ApiResponse({
    status: 400,
    description: 'Bad request - missing username or password',
  })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async login(@Body() request: LoginRequest, @Request() req: any): Promise<LoginResponse> {
    // The audit row's failure reason. Set immediately before each
    // throw and emitted once from the catch below, so there is a single
    // emission site rather than one per rejection branch. Server-side only:
    // the 401 RESPONSE stays deliberately uniform ('Invalid credentials' for
    // both unknown-user and bad-password) so it is never an account oracle.
    let failureReason = 'authentication_failed';
    let failedUserId: string | undefined;

    try {
      if (!request.username || !request.password) {
        failureReason = 'missing_credentials';
        throw new BadRequestException('Username and password are required');
      }

      // `Repository.findFirst` THROWS `DataNotFoundException` on
      // a miss (it never returns null), so the unknown-username case used to
      // land in the catch-all below and answer 'Authentication failed' while a
      // WRONG PASSWORD answered 'Invalid credentials'. That difference was a
      // username-enumeration oracle, contradicting the stated intent of the
      // identical-message rule further down. Normalising here makes both
      // branches indistinguishable to the client while still recording
      // distinct audit reasons server-side.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the repository's generic find props aren't narrowed to UserEntity here; the value is immediately guarded by the `if (!user)` below
      let user: any;
      try {
        // Case-insensitive (an admin's username defaults to their email), exact
        // case preferred — see `UserRepository.findByUsername`. A repository
        // failure is still folded into the same uniform 401 below.
        user = await this.userRepository.findByUsername(request.username, { resourceStatus: ResourceStatusType.ENABLED });
      } catch (error) {
        // A miss is the uniform 401 below; an OUTAGE must not look like one (it used to, so a
        // database blip read as "unknown user" in the audit trail and to the client).
        if (!this.isLookupMiss(error)) {
          failureReason = 'user_lookup_failed';
          this.logger.error({ message: 'Login user lookup failed', error });
          throw new ServiceUnavailableException('Authentication is temporarily unavailable');
        }
        user = null;
      }

      if (!user) {
        failureReason = 'unknown_or_disabled_user';
        throw new UnauthorizedException('Invalid credentials');
      }

      failedUserId = user.id;

      const isPasswordValid = await bcrypt.compare(request.password, user.password);
      if (!isPasswordValid) {
        failureReason = 'invalid_password';
        throw new UnauthorizedException('Invalid credentials');
      }

      // Service accounts are API-only principals (they authenticate
      // with API keys). Interactive login() is refused AFTER the password check
      // so the response cannot be used as an account-type oracle for guessed
      // credentials, and no lastLoginAt/lastActiveAt stamp is written.
      if (user.isServiceAccount) {
        failureReason = 'service_account_interactive_login';
        throw new UnauthorizedException('Service accounts cannot sign in interactively');
      }

      const userRoles = await this.getUserRoles(user.id);
      const roles = userRoles.map((role) => role.name);
      const isSuperAdmin = roles.includes(SUPER_ADMIN_ROLE);

      // Tenant validation: required for non-super-admin users
      let resolvedTenantId = '';
      let resolvedTenantKey = '';

      if (isSuperAdmin) {
        // Super Admins can optionally scope to a tenant
        if (request.tenantKey) {
          const tenant = await this.resolveTenant(request.tenantKey, (reason) => (failureReason = reason));
          resolvedTenantId = tenant.id;
          resolvedTenantKey = tenant.key;
        }
      } else {
        if (!request.tenantKey) {
          failureReason = 'tenant_key_required';
          throw new BadRequestException('Tenant key is required for non-admin users');
        }

        const tenant = await this.resolveTenant(request.tenantKey, (reason) => (failureReason = reason));
        resolvedTenantId = tenant.id;
        resolvedTenantKey = tenant.key;

        // Tenant validation flows through
        // `UserRoleAssignmentService` instead of touching Prisma directly.
        const tenantRoleAssignment = await this.userRoleAssignmentService.findActiveAssignmentForUserInTenant(user.id, resolvedTenantId);

        if (!tenantRoleAssignment) {
          failureReason = 'tenant_access_denied';
          throw new UnauthorizedException('User does not have access to the specified tenant');
        }

        // Full tenant membership = an enabled role AND an
        // enabled department. The 401 message is intentionally identical to
        // the role miss above so the response never reveals which half of the
        // membership is incomplete. (Service accounts never reach this point —
        // they are rejected right after the password check; the guard is
        // kept as defence-in-depth.)
        if (!user.isServiceAccount) {
          const tenantDepartment = await this.userDepartmentService.findActiveDepartmentForUserInTenant(user.id, resolvedTenantId);

          if (!tenantDepartment) {
            failureReason = 'tenant_access_denied';
            throw new UnauthorizedException('User does not have access to the specified tenant');
          }
        }
      }

      const permissions = await this.getUserPermissions(userRoles);

      // JWT_SECRET_KEY is sourced
      // from SecretsService (cache-warmed at bootstrap, placeholder
      // refused by main.ts's boot assertion). Unifies the sign-path with
      // JwtStrategy.verify-path so the two cannot diverge.
      // JWT_EXPIRES_IN stays on AppSettings (it's a tunable, not a
      // secret — same rationale as oidc.strategy.ts:82-83).
      const jwtSecretKey = await this.resolveJwtSecretKey();
      if (!jwtSecretKey) {
        throw new UnauthorizedException('Authentication system not configured');
      }
      const jwtExpiresIn = this.appSettingsService.getValueWithDefault('JWT_EXPIRES_IN', '1h') as string;

      // jti is randomBytes(16).hex — unpredictable, no
      // userId or timestamp leak. The legacy `auth-${user.id}-${Date.now()}`
      // shape was guessable and tied the jti's information density to the
      // user id, which is itself sometimes assumed-public elsewhere.
      const jti = randomBytes(16).toString('hex');

      // Persist the refresh token in Redis so it
      // can be validated server-side on refresh. Carry the resolvedTenantId
      // (active session) — NOT user.tenantId — so multi-tenant users keep
      // their selected tenant across refreshes.
      const issued = await this.refreshTokenService.issue({
        userId: user.id,
        tenantId: resolvedTenantId,
        jti,
      });

      const tokenPayload = {
        id: user.id,
        username: user.username,
        email: user.UserProfile?.email || '',
        roles,
        permissions,
        tenantId: resolvedTenantId,
        jti,
        // Ride the family id through the access-token
        // JWT so `logout` can revoke every refresh token in this session
        // family without a Redis lookup.
        refreshFamily: issued.family,
        jwtSecretKey,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        expiresIn: jwtExpiresIn as any,
      };

      const token = createJwt(tokenPayload);

      const refreshToken = issued.rawToken;

      await this.authService.trackAuthentication(user.id, {
        ip: req.ip || '127.0.0.1',
        userAgent: req.headers['user-agent'] || 'Unknown',
        endpoint: '/auth/login',
        method: 'POST',
      });

      try {
        user.lastLoginAt = new Date();
        user.lastActiveAt = new Date();
        await this.userRepository.update(user.id, user);
      } catch (error) {
        // Non-fatal: proceed with login() even if timestamp update fails
        this.logger.warn({ message: 'Login timestamp update failed', error, userId: user.id });
      }

      const userResponse = new LoginUserResponse({
        id: user.id,
        username: user.username,
        email: user.UserProfile?.email || '',
        roles,
        permissions,
        tenantId: resolvedTenantId,
        tenantKey: resolvedTenantKey,
      });

      // Rotation check (warning only, never blocks). Disabled by
      // default (maxAgeDays=0); a NULL passwordChangedAt (legacy user) never
      // counts as expired, so enabling the knob cannot lock anyone out.
      const passwordExpired = isPasswordExpired(
        (user as { passwordChangedAt?: Date | null }).passwordChangedAt ?? null,
        resolvePasswordPolicy(this.appSettingsService).maxAgeDays,
      );

      return {
        user: userResponse,
        token,
        refreshToken,
        ...(passwordExpired ? { passwordExpired } : {}),
      };
    } catch (error) {
      // Persist the rejected attempt (AuditLogService writes a
      // LOGIN row with success=false). Fire-and-forget: an audit failure must
      // never turn a 401 into a 500, and the handler swallows its own errors.
      this.emitAuthenticationFailed({
        userId: failedUserId,
        attemptedUsername: request.username,
        reason: failureReason,
        endpoint: '/auth/login',
        method: 'POST',
        tenantKey: request.tenantKey,
        req,
      });

      if (error instanceof UnauthorizedException || error instanceof BadRequestException || error instanceof ServiceUnavailableException) {
        throw error;
      }
      throw new UnauthorizedException('Authentication failed');
    }
  }

  /**
   * Emit the failed-authentication audit event.
   *
   * Deliberately carries only whitelisted, non-secret fields: the attempted
   * username (never the password), a stable machine-readable reason slug
   * (never the raw exception message, which could leak internals into the
   * persisted row), and request provenance.
   */
  private emitAuthenticationFailed(params: {
    userId?: string;
    attemptedUsername?: string;
    reason: string;
    endpoint: string;
    method: string;
    tenantKey?: string;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Express request; only `.ip` and `.headers['user-agent']` are read, both optional
    req?: any;
  }): void {
    // `EventEmitter2.emit` is SYNCHRONOUS, so a listener (or a downed event
    // bus) throwing here would replace the caller's 401 with a 500 — turning
    // an audit outage into an authentication outage, and handing attackers a
    // way to distinguish failure modes. Contained unconditionally.
    try {
      this.eventEmitter?.emit(EventTypes.UserAuthenticationFailed, {
        userId: params.userId,
        attemptedUsername: params.attemptedUsername,
        reason: params.reason,
        endpoint: params.endpoint,
        method: params.method,
        tenantKey: params.tenantKey,
        ip: params.req?.ip || '127.0.0.1',
        userAgent: params.req?.headers?.['user-agent'] || 'Unknown',
        timestamp: new Date(),
      });
    } catch (error) {
      this.logger.error(
        `Failed to emit authentication-failure audit event (reason=${params.reason}): ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @Authorize()
  @ApiBearerAuth()
  @ApiOperation({ summary: 'User logout' })
  @ApiResponse({
    status: 200,
    description: 'Logout successful',
    type: LogoutResponse,
  })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized - invalid or missing token',
  })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async logout(@Request() req: any): Promise<LogoutResponse> {
    const user = this.clsService.get('user');

    // Revoke the access token's jti so any in-flight
    // request bearing this token is rejected at the very next hop. Mirrors
    // the `revokeImpersonation` pattern. Best-effort — a Redis outage must
    // NOT leave the client stuck (the tokens have already been discarded
    // client-side).
    if (user?.jti) {
      try {
        await this.jwtRevocationService.revoke(user.jti, user.exp);
      } catch (error) {
        // Not thrown (see comment above) but never silent: a token that outlives its logout is
        // a security-relevant fact.
        this.logger.error({ message: 'Logout access-token revocation failed', error, userId: user.id });
      }
    }

    // Revoke the ENTIRE refresh-token family so the
    // chain of rotated refresh tokens (login() → refresh → refresh → …) is
    // dead. Without this, an attacker who exfiltrated any token earlier
    // in the chain could still rotate forward.
    if (user?.refreshFamily) {
      try {
        await this.refreshTokenService.revokeFamily(user.refreshFamily);
      } catch (error) {
        this.logger.error({ message: 'Logout refresh-family revocation failed', error, userId: user.id });
      }
    }

    // Best-effort tracking of the logout event.
    if (user) {
      try {
        await this.authService.trackAuthentication(user.id, {
          ip: req.ip || '127.0.0.1',
          userAgent: req.headers['user-agent'] || 'Unknown',
          endpoint: '/auth/logout',
          method: 'POST',
        });
      } catch (error) {
        // Non-fatal — already revoked tokens, response stays success.
        this.logger.warn({ message: 'Logout tracking failed', error, userId: user.id });
      }
    }

    return {
      success: true,
      message: 'Successfully logged out',
    };
  }

  @Get('me')
  @HttpCode(HttpStatus.OK)
  @Authorize()
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get current user information' })
  @ApiResponse({
    status: 200,
    description: 'Current user information retrieved successfully',
    type: MeResponse,
  })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized - invalid or missing token',
  })
  // eslint-disable-next-line @typescript-eslint/no-unused-vars, @typescript-eslint/no-explicit-any
  async me(@Request() req: any): Promise<MeResponse> {
    try {
      const user = this.clsService.get('user');
      if (!user) {
        throw new UnauthorizedException('User not found in context');
      }

      const dbUser = await this.userRepository.findFirst({
        filters: {
          id: user.id,
          resourceStatus: { equals: ResourceStatusType.ENABLED },
        },
        relations: { UserProfile: true },
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any);

      if (!dbUser) {
        throw new UnauthorizedException('User not found');
      }

      const userRoles = await this.getUserRoles(dbUser.id);
      const roles = userRoles.map((role) => role.name);
      const permissions = await this.getUserPermissions(userRoles);

      return new MeResponse({
        id: dbUser.id,
        username: dbUser.username,
        email: dbUser.UserProfile?.email || '',
        roles,
        permissions,
      });
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw error;
      }
      throw new UnauthorizedException('Failed to retrieve user information');
    }
  }

  /**
   * Record a DENIED impersonation attempt as a dedicated
   * audit event. The legacy `UserAuthenticated` bracket is success-only, so
   * denials were previously invisible to the audit trail. Fire-and-forget — an
   * audit failure must never mask the authorization error being thrown.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private recordImpersonationDenied(req: any, adminId: string, targetUserId: string, reason: string): void {
    this.eventEmitter?.emit(ImpersonationEvents.Denied, {
      adminId,
      targetUserId,
      success: false,
      reason,
      endpoint: '/auth/impersonate',
      method: 'POST',
      ip: req.ip || '127.0.0.1',
      userAgent: req.headers['user-agent'] || 'Unknown',
      timestamp: new Date(),
    } satisfies ImpersonationEventPayload);
  }

  @Post('impersonate')
  // 10 req/min: same envelope as the retired class-wide
  // throttle, kept explicit. Impersonation is an admin-tier action and
  // does not need the more permissive SDK-poll bound.
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @HttpCode(HttpStatus.OK)
  @Authorize()
  @ApiBearerAuth()
  // A SUPER_ADMIN MAY impersonate() a TENANT_ADMIN (and any
  // non-super-admin) cross-tenant; only SUPER_ADMIN TARGETS can never be
  // impersonated. A TENANT_ADMIN may impersonate() only non-admin users within
  // its OWN tenant.
  @ApiOperation({
    summary: 'Impersonate another user (admin only)',
    description:
      'Mints a short-lived impersonation token. A SUPER_ADMIN may impersonate any ' +
      'non-super-admin user cross-tenant — including a TENANT_ADMIN. A TENANT_ADMIN may impersonate ' +
      'only non-admin users within its own tenant. SUPER_ADMIN targets ' +
      'can never be impersonated.',
  })
  @ApiResponse({
    status: 200,
    description: 'Impersonation token generated',
    type: ImpersonateResponse,
  })
  @ApiResponse({ status: 401, description: 'Unauthorized - caller is not an administrator' })
  @ApiResponse({ status: 403, description: 'Forbidden - tenant admin cannot impersonate outside its own tenant' })
  @ApiResponse({ status: 400, description: 'Invalid target (e.g. a super-admin target) or missing tenant assignment' })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async impersonate(@Body() request: ImpersonateRequest, @Request() req: any): Promise<ImpersonateResponse> {
    const adminUser = this.clsService.get('user');
    if (!adminUser) {
      throw new UnauthorizedException('User not found in context');
    }

    // Nested impersonation is never allowed: an impersonated
    // session (impersonatedBy claim present) cannot start another. Backported
    // to this legacy route so no nesting path remains.
    if (adminUser.impersonatedBy) {
      this.recordImpersonationDenied(req, adminUser.id, request.targetUserId, ImpersonationDeniedReason.NestedImpersonation);
      throw new ForbiddenException('An impersonated session cannot start another impersonation');
    }

    // Self-impersonation guard (backported alongside the nested one).
    if (request.targetUserId === adminUser.id) {
      this.recordImpersonationDenied(req, adminUser.id, request.targetUserId, ImpersonationDeniedReason.SelfImpersonation);
      throw new BadRequestException('You cannot impersonate yourself');
    }

    const adminRoles = await this.getUserRoles(adminUser.id);
    const adminRoleNames = adminRoles.map((r) => r.name);
    // SUPER_ADMIN is the elevated cross-tenant
    // role (unrestricted); it carries the cross-tenant bypass below.
    const isSuperAdmin = adminRoleNames.includes(SUPER_ADMIN_ROLE);
    const isTenantAdmin = adminRoleNames.some((r) => ['TENANT_ADMIN', 'admin', 'system-admin'].includes(r));
    if (!isSuperAdmin && !isTenantAdmin) {
      this.recordImpersonationDenied(req, adminUser.id, request.targetUserId, ImpersonationDeniedReason.CallerNotAdmin);
      throw new UnauthorizedException('Only administrators can impersonate users');
    }

    const targetUser = await this.userRepository.findFirst({
      filters: {
        id: request.targetUserId,
        resourceStatus: { equals: ResourceStatusType.ENABLED },
      },
      relations: { UserProfile: true },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any);

    if (!targetUser) {
      throw new BadRequestException('Target user not found');
    }

    // A service account is an API-only principal; impersonating one
    // would mint the interactive session it must never have.
    if (targetUser.isServiceAccount) {
      this.recordImpersonationDenied(req, adminUser.id, targetUser.id, ImpersonationDeniedReason.TargetIsServiceAccount);
      throw new BadRequestException('Cannot impersonate a service account');
    }

    const targetRoles = await this.getUserRoles(targetUser.id);
    const targetRoleNames = targetRoles.map((r) => r.name);
    // A SUPER_ADMIN target can never be
    // impersonated.
    const targetIsSuperAdmin = targetRoleNames.includes(SUPER_ADMIN_ROLE);
    const targetIsTenantAdmin = targetRoleNames.some((r) => ['TENANT_ADMIN', 'admin', 'system-admin'].includes(r));

    if (targetIsSuperAdmin) {
      this.recordImpersonationDenied(req, adminUser.id, targetUser.id, ImpersonationDeniedReason.TargetIsSuperAdmin);
      throw new BadRequestException('Cannot impersonate a super administrator');
    }

    if (isTenantAdmin && !isSuperAdmin && targetIsTenantAdmin) {
      this.recordImpersonationDenied(req, adminUser.id, targetUser.id, ImpersonationDeniedReason.TenantAdminTargetNotAllowed);
      throw new BadRequestException('Tenant administrators cannot impersonate other administrators');
    }

    const targetPermissions = await this.getUserPermissions(targetRoles);

    // Resolve the impersonation
    // tenant from the target user's ENABLED userRoleAssignments via the
    // application service (no direct Prisma access). Caller may pin a
    // specific tenant via `targetTenantId`; otherwise we pick the oldest
    // assignment for backward compatibility with the previous behavior.
    const targetTenantIds = await this.userRoleAssignmentService.findActiveTenantIdsForUser(targetUser.id);

    let resolvedTenantId: string;
    if (request.targetTenantId) {
      if (!targetTenantIds.includes(request.targetTenantId)) {
        throw new BadRequestException('Target user is not assigned to the requested tenant');
      }
      resolvedTenantId = request.targetTenantId;
    } else {
      resolvedTenantId = targetTenantIds[0] ?? '';
    }

    if (!resolvedTenantId) {
      throw new BadRequestException('Target user has no tenant assignment. Assign the user to a tenant before impersonating.');
    }

    // Tenant admins must not impersonate() users outside their
    // own tenant. SUPER_ADMIN remains unrestricted (cross-tenant impersonation
    // is part of the business requirement for super admins).
    if (!isSuperAdmin) {
      const adminTenantId = adminUser.tenantId;
      if (!adminTenantId) {
        throw new BadRequestException('Tenant admin missing tenant context');
      }
      if (adminTenantId !== resolvedTenantId) {
        this.recordImpersonationDenied(req, adminUser.id, targetUser.id, ImpersonationDeniedReason.CrossTenantDenied);
        throw new ForbiddenException('Tenant admin cannot impersonate users outside their own tenant');
      }
    }

    // TASK-1057 — `impersonation.start`: 400 CONFIRMATION_REQUIRED when the platform requires a reason
    // (off by default since 2026-10-11), after the audited denial gates above so every refused attempt
    // keeps its own code, and before anything is minted.
    if (!this.confirmations) {
      throw new ServiceUnavailableException('Impersonation is unavailable: action confirmations are not wired.');
    }
    const confirmation = this.confirmations.assert('impersonation.start', { value: request.reason });
    // Owner, 2026-10-11 — no reason given (the platform does not require one) records the default.
    const reason = request.reason?.trim() || DEFAULT_IMPERSONATION_REASON;

    // See login() for the JWT_SECRET_KEY resolution rationale.
    const jwtSecretKey = await this.resolveJwtSecretKey();
    if (!jwtSecretKey) {
      throw new UnauthorizedException('Authentication system not configured');
    }
    const jwtImpersonationExpiresIn = this.appSettingsService.getValueWithDefault('JWT_IMPERSONATION_EXPIRES_IN', '15m') as string;

    const tokenPayload = {
      id: targetUser.id,
      username: targetUser.username,
      email: targetUser.UserProfile?.email || '',
      roles: targetRoleNames,
      permissions: targetPermissions,
      tenantId: resolvedTenantId,
      impersonatedBy: adminUser.id,
      // Unpredictable jti (randomBytes(16).hex), same hygiene as
      // login()/refresh. The stable `impersonate()-` prefix is retained so audit /
      // log filtering on impersonation tokens still works; no admin/target id
      // or timestamp is leaked into the claim anymore.
      jti: `impersonate-${randomBytes(16).toString('hex')}`,
      jwtSecretKey,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expiresIn: jwtImpersonationExpiresIn as any,
    };

    const token = createJwt(tokenPayload);

    await this.authService.trackAuthentication(adminUser.id, {
      ip: req.ip || '127.0.0.1',
      userAgent: req.headers['user-agent'] || 'Unknown',
      endpoint: '/auth/impersonate',
      method: 'POST',
    });

    // Explicit IMPERSONATION start bracket. The AuditAction enum
    // is frozen (no migration in scope), so START reuses IMPERSONATED_ACTION +
    // the IMPERSONATION eventType, discriminated by `phase` inside the row's
    // data JSON (persisted by AuditLogService.handleUserAuthenticatedEvent).
    // Fire-and-forget like the per-request interceptor — an audit failure must
    // never break the impersonation mint.
    this.eventEmitter?.emit(EventTypes.UserAuthenticated, {
      userId: adminUser.id,
      impersonatedUserId: targetUser.id,
      phase: 'START',
      endpoint: '/auth/impersonate',
      method: 'POST',
      ip: req.ip || '127.0.0.1',
      userAgent: req.headers['user-agent'] || 'Unknown',
      timestamp: new Date(),
      reason,
      confirmation,
    });

    // Dedicated, semantically named start event (in addition
    // to the legacy bracket above) so audit consumers get a precise signal.
    this.eventEmitter?.emit(ImpersonationEvents.Started, {
      adminId: adminUser.id,
      targetUserId: targetUser.id,
      tenantId: resolvedTenantId,
      success: true,
      reason,
      confirmation,
      endpoint: '/auth/impersonate',
      method: 'POST',
      ip: req.ip || '127.0.0.1',
      userAgent: req.headers['user-agent'] || 'Unknown',
      timestamp: new Date(),
    } satisfies ImpersonationEventPayload);

    // Resolve the target's PRIMARY department for the
    // impersonation tenant so the SDK preference cascade keeps the impersonated
    // doctor's department tier (without it, effectiveDepartmentId resolves to
    // null during impersonation). Absent assignment ⇒ leave departmentId unset.
    const targetPrimaryDepartment = await this.userDepartmentService.findActiveDepartmentForUserInTenant(targetUser.id, resolvedTenantId);

    const userResponse = new ImpersonateUserResponse({
      id: targetUser.id,
      username: targetUser.username,
      email: targetUser.UserProfile?.email || '',
      roles: targetRoleNames,
      permissions: targetPermissions,
      tenantId: resolvedTenantId || undefined,
      departmentId: targetPrimaryDepartment?.id,
    });

    return {
      user: userResponse,
      token,
      impersonatedBy: adminUser.id,
    };
  }

  @Post('impersonate/renew')
  // Each console tab renews on its own schedule, and a page load can 401 a dozen calls at once.
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  @HttpCode(HttpStatus.OK)
  @Authorize()
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Renew an impersonation with a new act-as token',
    description:
      "Called with the OPERATOR's bearer token, never the act-as token, and carrying the act-as token in the body. It may already have expired, but must be genuine, " +
      'unrevoked and minted for this operator. Every impersonation rule is checked again against the current roles and target, and the total length is capped by ' +
      '`auth.impersonation.maxSessionMinutes`. The new token keeps the original target, tenant and lifetime. Force-audited.',
  })
  @ApiResponse({ status: 200, description: 'Act-as token renewed', type: RenewImpersonationResponse })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({
    status: 403,
    description:
      "Renewal refused: the token is not this operator's, is revoked, has reached the maximum length, or the operator or target no longer qualifies",
  })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async renewImpersonation(@Body() request: RenewImpersonationRequest, @Request() req: any): Promise<RenewImpersonationResponse> {
    const actor = this.clsService.get('user');
    if (!actor) {
      throw new UnauthorizedException('User not found in context');
    }
    // The operator authenticates this call; an act-as token cannot extend itself.
    if (actor.impersonatedBy) {
      throw new ForbiddenException('An impersonated session cannot renew impersonation');
    }
    const jwtSecretKey = await this.resolveJwtSecretKey();
    if (!jwtSecretKey) {
      throw new UnauthorizedException('Authentication system not configured');
    }

    let claims: ImpersonationClaims;
    try {
      claims = jwt.verify(request.impersonationToken, jwtSecretKey, { ignoreExpiration: true }) as ImpersonationClaims;
    } catch {
      // swallow-ok: a bad token is the refusal below
      throw new ForbiddenException('Impersonation cannot be renewed');
    }
    if (claims.impersonatedBy !== actor.id || !claims.jti?.startsWith('impersonate-') || (await this.jwtRevocationService.isRevoked(claims.jti))) {
      throw new ForbiddenException('Impersonation cannot be renewed');
    }

    // A first token has no start claim: it was issued when the impersonation began.
    const startedAt = claims.impersonationStartedAt ?? claims.iat;
    const maxMinutes = this.appSettingsService.getValueWithDefault<number>(
      AUTH_IMPERSONATION_MAX_SESSION_MINUTES_KEY,
      AUTH_IMPERSONATION_MAX_SESSION_MINUTES_DEFAULT,
    );
    const remainingSeconds = startedAt + maxMinutes * 60 - Math.floor(Date.now() / 1000);
    if (remainingSeconds <= 0) {
      throw new ForbiddenException('Impersonation has reached its maximum length');
    }

    // The same rules as starting one, against today's roles: a revoked role outlives its JWT.
    const actorRoleNames = (await this.getUserRoles(actor.id)).map((role) => role.name);
    const isSuperAdmin = actorRoleNames.includes(SUPER_ADMIN_ROLE);
    const isTenantAdmin = actorRoleNames.some((role) => ['TENANT_ADMIN', 'admin', 'system-admin'].includes(role));
    if (!isSuperAdmin && (!isTenantAdmin || actor.tenantId !== claims.tenantId)) {
      throw new ForbiddenException('Impersonation cannot be renewed');
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- same as impersonate(): repository find props aren't narrowed to UserEntity
    let targetUser: any = null;
    try {
      targetUser = await this.userRepository.findFirst({
        filters: { id: claims.id, resourceStatus: { equals: ResourceStatusType.ENABLED } },
        relations: { UserProfile: true },
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any);
    } catch (error) {
      if (!this.isLookupMiss(error)) throw error;
    }
    if (!targetUser || targetUser.isServiceAccount) {
      throw new ForbiddenException('Impersonation cannot be renewed');
    }
    const targetRoles = await this.getUserRoles(targetUser.id);
    const targetRoleNames = targetRoles.map((role) => role.name);
    const targetIsTenantAdmin = targetRoleNames.some((role) => ['TENANT_ADMIN', 'admin', 'system-admin'].includes(role));
    const targetTenantIds = await this.userRoleAssignmentService.findActiveTenantIdsForUser(targetUser.id);
    if (targetRoleNames.includes(SUPER_ADMIN_ROLE) || (!isSuperAdmin && targetIsTenantAdmin) || !targetTenantIds.includes(claims.tenantId)) {
      throw new ForbiddenException('Impersonation cannot be renewed');
    }

    const token = createJwt({
      id: targetUser.id,
      username: targetUser.username,
      email: targetUser.UserProfile?.email || '',
      roles: targetRoleNames,
      permissions: await this.getUserPermissions(targetRoles),
      tenantId: claims.tenantId,
      impersonatedBy: actor.id,
      impersonationStartedAt: startedAt,
      jti: `impersonate-${randomBytes(16).toString('hex')}`,
      jwtSecretKey,
      // The lifetime this impersonation already had, never past the ceiling.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expiresIn: `${Math.min(claims.exp - claims.iat, remainingSeconds)}s` as any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any);
    const { exp } = jwt.decode(token) as { exp: number };
    const expiresAt = new Date(exp * 1000).toISOString();

    this.eventEmitter?.emit(SysEventType.ResourceViewed, {
      responsibleEntityId: actor.id,
      responsibleIp: req.ip || '127.0.0.1',
      resourceType: ResourceType.User,
      resourceId: targetUser.id,
      correlationId: this.clsService.get('correlationId') ?? undefined,
      tenantId: this.clsService.get('tenantId') || claims.tenantId,
      forceAuditLog: true,
      data: {
        action: USER_IMPERSONATION_RENEWED,
        impersonatorUserId: actor.id,
        targetUserId: targetUser.id,
        tenantId: claims.tenantId,
        startedAt: new Date(startedAt * 1000).toISOString(),
        expiresAt,
      },
    });

    return { token, expiresAt };
  }

  @Post('refresh')
  // 60 req/min: the SDK rotates refresh tokens aggressively
  // (single-use refresh); the previous 10/min class-wide
  // limit tripped legitimate clients in production.
  @Throttle({ default: { limit: 60, ttl: 60000 } })
  @Public()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Refresh access token' })
  @ApiResponse({ status: 200, description: 'Token refreshed', type: RefreshTokenResponse })
  @ApiResponse({ status: 401, description: 'Invalid or expired refresh token' })
  async refresh(@Body() body: RefreshTokenRequest): Promise<RefreshTokenResponse> {
    if (!body.refreshToken) {
      throw new BadRequestException('Refresh token is required');
    }

    // Server-side validation through
    // RefreshTokenService. A prior `parts.split('_')` parser took
    // client-supplied input as the userId — a security hole, and the reason
    // that parser is retired. RefreshTokenService.consume:
    //   - looks the token up by sha256(token)
    //   - returns the ORIGINAL session's userId, tenantId, jti, and family
    //   - deletes the record (single-use) and flags reuse for family-revoke
    //   - throws UnauthorizedException on miss / reuse (let it bubble up)
    // A miss/reuse here is the single strongest token-theft
    // signal the platform emits (RFC 6749 §10.4 family reuse), so it gets an
    // audit row before the 401 bubbles up.
    let consumed: Awaited<ReturnType<typeof this.refreshTokenService.consume>>;
    try {
      consumed = await this.refreshTokenService.consume(body.refreshToken);
    } catch (error) {
      this.emitAuthenticationFailed({
        reason: 'refresh_token_rejected',
        endpoint: '/auth/refresh',
        method: 'POST',
      });
      throw error;
    }

    // Same `findFirst`-throws contract as login(): without this the
    // disabled-account branch below was unreachable, so the request surfaced
    // a raw DataNotFoundException (mapped to 404) instead of the intended
    // 401 — and emitted no audit row.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- same as login(): repository find props aren't narrowed to UserEntity, and the value is guarded by the `if (!user)` below
    let user: any;
    try {
      user = await this.userRepository.findFirst({
        filters: {
          id: consumed.userId,
          resourceStatus: { equals: ResourceStatusType.ENABLED },
        },
        relations: { UserProfile: true },
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any);
    } catch (error) {
      // Only a miss means "disabled or deleted". An outage used to fall in here too, and the
      // refresh was answered as a revoked account instead of a retryable failure.
      if (!this.isLookupMiss(error)) {
        this.logger.error({ message: 'Refresh user lookup failed', error, userId: consumed.userId });
        throw error;
      }
      user = null;
    }

    if (!user) {
      // The refresh token was valid but the account has since been disabled or
      // deleted — the exact window the access-token not-before stamp also
      // covers.
      this.emitAuthenticationFailed({
        userId: consumed.userId,
        reason: 'user_disabled_or_missing',
        endpoint: '/auth/refresh',
        method: 'POST',
      });
      throw new UnauthorizedException('User not found or disabled');
    }

    const userRoles = await this.getUserRoles(user.id);
    const roles = userRoles.map((role) => role.name);
    const permissions = await this.getUserPermissions(userRoles);

    // See login() for the JWT_SECRET_KEY resolution rationale.
    const jwtSecretKey = await this.resolveJwtSecretKey();
    if (!jwtSecretKey) {
      throw new UnauthorizedException('Authentication system not configured');
    }
    const jwtExpiresIn = this.appSettingsService.getValueWithDefault('JWT_EXPIRES_IN', '1h') as string;

    // Fresh unpredictable jti per rotation.
    const newJti = randomBytes(16).toString('hex');

    // Refresh stays scoped to the tenant that ORIGINALLY
    // issued the token — NOT a tenant the user has since been moved into.
    // The cross-tenant carry-through is the whole point.
    const issued = await this.refreshTokenService.issue({
      userId: consumed.userId,
      tenantId: consumed.tenantId,
      jti: newJti,
      // Keep the family stable across the rotation so logout-by-family
      // continues to nuke the full chain (RFC 6749 §10.4).
      family: consumed.family,
    });

    const tokenPayload = {
      id: user.id,
      username: user.username,
      email: user.UserProfile?.email || '',
      roles,
      permissions,
      tenantId: consumed.tenantId,
      jti: newJti,
      refreshFamily: issued.family,
      jwtSecretKey,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expiresIn: jwtExpiresIn as any,
    };

    const token = createJwt(tokenPayload);

    return { token, refreshToken: issued.rawToken };
  }

  @Post('stream-ticket')
  @HttpCode(HttpStatus.OK)
  @Authorize()
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Issue a single-use, 30-second ticket for authenticating SSE streams',
    description:
      'Returns a single-use ticket bound to the requested scope (e.g. `consultation_job:<jobId>`). The SDK passes the ticket as `?ticket=<ticket>` when opening the SSE endpoint, avoiding the HIPAA-sensitive pattern of putting the long-lived JWT in the URL query string.',
  })
  @ApiResponse({ status: 200, description: 'Ticket issued', type: IssueStreamTicketResponse })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  @ApiResponse({
    status: 503,
    description:
      'The session or ticket store is unavailable (an `stt_session:` scope reads the session store first), so no ticket was issued. Retry after `Retry-After`.',
  })
  async issueStreamTicket(@Body() body: IssueStreamTicketRequest): Promise<IssueStreamTicketResponse> {
    const user = this.clsService.get('user');
    if (!user?.id) {
      throw new UnauthorizedException('User context not available');
    }
    // The ACTIVE (CLS) tenant wins so a super admin's selected
    // `X-Tenant-Id` propagates into the ticket (`??` would have kept an empty-
    // string JWT tenant); fall back to the JWT tenant, then null.
    const tenantId = this.clsService.get('tenantId') || user.tenantId || null;

    // Defense-in-depth: any consultation-id-keyed
    // `consultation_*:<id>` ticket may only be minted for a consultation in the
    // caller's (active) tenant. The SSE routes are `@TenantOwnedResource`, but
    // the ticket bypasses that interceptor, so we re-check ownership here
    // before issuing.
    await this.assertConsultationScopeOwnership(body.scope, tenantId);

    // Same posture for `stt_session:<sessionId>` (live transcript WS), except
    // the session is owned by ONE USER: it must be bound to the caller's
    // (active) tenant AND to the caller themselves. Fail-closed: a missing
    // binding, an ownerless binding, and a colleague's session all 404.
    await this.assertSttSessionScopeOwnership(body.scope, tenantId, user.id);

    // Same posture for `workflow_run:<runId>` ( exposure-plane SSE
    // route): the run must belong to the caller's (active) tenant.
    // Fail-closed: a missing/foreign run 404s too.
    await this.assertWorkflowRunScopeOwnership(body.scope, tenantId);

    // TASK-1038 E2 (fix 2) — `workflow_run_trace:<runId>` (the console's admin trace) is minted
    // ONLY here, on the JWT plane, and only for a caller the trace itself admits.
    await this.assertWorkflowRunTraceScope(body.scope, tenantId);

    // `tts_session:<sessionId>` was the only stream-ticket
    // scope prefix with NO branch here. This is deliberately NOT an ownership
    // check; read `assertTtsSessionScopeShape` for why one is impossible today
    // and what would make it possible.
    this.assertTtsSessionScopeShape(body.scope, tenantId);

    // Finding H-02 — `dna_job:<jobId>` had NO branch here. The job's
    // `returnvalue` is a clinician's private writing-style model and the queue
    // is global with enumerable ids, so the ticket must only be mintable by the
    // job's owner (same tenant + same doctor as stamped on the payload).
    await this.assertDnaJobScopeOwnership(body.scope, tenantId, user.id);

    // TASK-1104 AC-9 — `user_notifications:<userId>` opens ONE user's inbox stream, and the SSE
    // route's ticket check is only `scope === namespace:<:userId>`, so this mint is the whole
    // boundary: the suffix must be the caller's own id. A colleague's id and the `me` alias both 404.
    AuthController.assertUserNotificationsScopeIsOwn(body.scope, user.id);

    // TASK-1143 — `consultation_live:<tenantId>` opens a whole tenant's change stream, and the SSE
    // route only compares the scope to the tenant stored on the ticket, so this mint is the boundary.
    await this.assertConsultationLiveScope(body.scope, tenantId);

    // TASK-1143 — `consultation_live_transcript:<id>` opens a session's decrypted transcript. Its
    // tenant was asserted above, with the `consultation_*` family; this is who may read it.
    await this.assertConsultationLiveTranscriptScope(body.scope, tenantId);

    // Finding H-02 — LAST, after every branch above: an unrecognised scope
    // namespace is rejected rather than silently minted.
    AuthController.assertKnownScopeNamespace(body.scope);

    const issued = await this.streamTicketService.issueTicket({
      userId: user.id,
      tenantId,
      scope: body.scope,
      // Carry the impersonatedBy claim through the
      // ticket so the SSE/WS request restored from the ticket can fire the
      // ImpersonationAuditInterceptor and produce a HIPAA-compliant audit row.
      impersonatedBy: user.impersonatedBy ?? null,
    });
    return {
      ticket: issued.ticket,
      expiresAt: issued.expiresAt,
      scope: issued.scope,
    };
  }

  /**
   * Stream-ticket scopes under `consultation_*` whose suffix is NOT a
   * consultation id, exempted from the mint-time consultation-ownership check.
   * `consultation_job:<jobId>` is keyed by jobId — its ownership is enforced by
   * the job routes' `@TenantOwnedResource('ConsultationJob', 'jobId')` guard.
   * Every OTHER `consultation_*` namespace (current or future) is
   * ownership-checked fail-closed below.
   */
  private static readonly NON_CONSULTATION_ID_SCOPES: ReadonlySet<string> = new Set(['consultation_job', CONSULTATION_LIVE_TICKET_NAMESPACE]);

  /**
   * For any consultation-id-keyed
   * `consultation_*:<id>` ticket scope (live-summary, harness-progress, and any
   * future sibling), verify the consultation belongs to the caller's active
   * tenant before minting. A missing OR cross-tenant consultation both yield
   * 404 (no existence leak), matching the SSE routes' `@TenantOwnedResource`
   * semantics. Non-consultation scopes pass through untouched. The explicit
   * tenant match is belt-and-suspenders for super admins whose `findById` may
   * not be auto-scoped by the Prisma tenant extension.
   */
  private async assertConsultationScopeOwnership(scope: string, activeTenantId: string | null): Promise<void> {
    const match = /^(consultation_[a-z0-9_]+):(.*)$/.exec(scope ?? '');
    if (!match) {
      return;
    }
    const [, namespace, consultationId] = match;
    if (AuthController.NON_CONSULTATION_ID_SCOPES.has(namespace)) {
      return;
    }
    let consultationTenantId: string | null | undefined;
    if (consultationId) {
      try {
        const consultation = await this.consultationRepository.findById(consultationId);
        consultationTenantId = consultation?.tenantId;
      } catch (error) {
        if (!this.isLookupMiss(error)) {
          this.logger.error({ message: 'Stream-ticket consultation lookup failed', error, consultationId });
          throw error;
        }
        consultationTenantId = undefined;
      }
    }
    if (consultationTenantId === undefined || consultationTenantId === null || (activeTenantId !== null && consultationTenantId !== activeTenantId)) {
      throw new NotFoundException('Consultation not found');
    }
  }

  /** Scope prefix for live-transcript WS tickets consumed by `SttWsGateway`. */
  private static readonly STT_SESSION_SCOPE_PREFIX = 'stt_session:';

  /**
   * `stt_session:<sessionId>` tickets used to silently bypass the
   * consultation-only check above, so any authenticated user who learned a
   * foreign sessionId could mint a live-transcript WS ticket for it. Round 1
   * closed the cross-TENANT half by resolving the session's owning tenant
   * from the gateway-side binding written at session create.
   *
   * That comparison was still tenant-only, and a live STT session belongs to
   * ONE USER: a colleague inside the same tenant could mint a ticket for an
   * in-progress consultation, connect, and have the audio-ingest + transcript
   * stream transplanted onto their socket. The binding now records the owning
   * user too, and BOTH must match.
   *
   * A missing binding, an ownerless (legacy) binding, a tenant mismatch, an
   * owner mismatch, and a lookup failure all yield 404 (no existence leak) —
   * mirroring the `StreamSession` interceptor branch that guards the sibling
   * refresh-ticket / close / switch routes. No super-admin bypass: not owning
   * the session is not owning the session. Non-`stt_session` scopes pass
   * through untouched.
   */
  private async assertSttSessionScopeOwnership(scope: string, activeTenantId: string | null, callerUserId: string): Promise<void> {
    if (!scope?.startsWith(AuthController.STT_SESSION_SCOPE_PREFIX)) {
      return;
    }
    const sessionId = scope.slice(AuthController.STT_SESSION_SCOPE_PREFIX.length);
    let binding: StreamSessionBinding | null;
    try {
      binding = await this.streamSessionTenantBinding.lookupBinding(sessionId);
    } catch (error) {
      // `lookupBinding` answers a miss with null; a throw is a cache outage, not a 404.
      // TASK-1184 W8 E6 — a store outage is a retryable 503 (+ Retry-After), never a mint.
      this.logger.error({ message: 'Stream-ticket session binding lookup failed', error, sessionId });
      throw streamSessionLookupFailure(error);
    }
    if (binding === null || binding.tenantId !== activeTenantId) {
      throw new NotFoundException('Session not found');
    }
    if (!binding.userId || binding.userId !== callerUserId) {
      throw new NotFoundException('Session not found');
    }
  }

  /**
   * Scope prefix for `workflow_run:<runId>` tickets consumed by the exposure-plane SSE route
   * (`WorkflowsController.streamRunStatus`).
   */
  private static readonly WORKFLOW_RUN_SCOPE_PREFIX = 'workflow_run:';

  /**
   * `workflow_run:<runId>` tickets must be bound to the caller's active tenant. Reuses
   * `IWorkflowRunService.getRun`, which already 404s a foreign-tenant or unknown runId
   * (404-over-403) — rather than adding a second lookup path here. `activeTenantId === null`
   * fails closed the same way `assertSttSessionScopeOwnership` does (no active tenant can own
   * any run). Non-`workflow_run` scopes pass through untouched.
   */
  private async assertWorkflowRunScopeOwnership(scope: string, activeTenantId: string | null): Promise<void> {
    if (!scope?.startsWith(AuthController.WORKFLOW_RUN_SCOPE_PREFIX)) {
      return;
    }
    if (!activeTenantId) {
      throw new NotFoundException('Run not found');
    }
    const runId = scope.slice(AuthController.WORKFLOW_RUN_SCOPE_PREFIX.length);
    try {
      await this.workflowRunService.getRun(activeTenantId, runId);
    } catch (error) {
      if (!this.isLookupMiss(error)) {
        this.logger.error({ message: 'Stream-ticket workflow run lookup failed', error, runId });
        throw error;
      }
      throw new NotFoundException('Run not found');
    }
  }

  /** Scope prefix for the ADMIN TRACE ticket (`WorkflowRunTraceController.streamTrace`). */
  private static readonly WORKFLOW_RUN_TRACE_SCOPE_PREFIX = 'workflow_run_trace:';

  /**
   * TASK-1038 E2 (fix 2) — `workflow_run_trace:<runId>`, the admin trace's OWN namespace.
   *
   * The trace used to accept `workflow_run:` tickets, which the business route mints for API keys
   * and service accounts. A ticket restores the BOUND HUMAN, so a machine credential whose human
   * is a TENANT_ADMIN reached the admin plane (policy A2). This namespace is mintable only here —
   * the JWT plane (`@ForbidApiKey()`, no svc scope) — and only after:
   *
   * 1. a service-account context is refused outright (403, belt and braces over the missing
   *    svc scope);
   * 2. the trace's own audience check, `WorkflowRunTraceAccessService.assertCanTrace` — a super
   *    admin, or a tenant admin of the working tenant (403 `RUN_TRACE_FORBIDDEN`). Row-INDEPENDENT,
   *    so it runs FIRST: every non-admin gets the same 403 whether the id exists or not;
   * 3. the run's ownership in the active tenant (404-over-403).
   *
   * Absent access service ⇒ 403: fail closed. Non-trace scopes pass through untouched.
   */
  private async assertWorkflowRunTraceScope(scope: string, activeTenantId: string | null): Promise<void> {
    if (!scope?.startsWith(AuthController.WORKFLOW_RUN_TRACE_SCOPE_PREFIX)) {
      return;
    }
    const forbidden = () =>
      new ForbiddenException({
        code: 'RUN_TRACE_FORBIDDEN',
        message: 'The run trace is readable only by a super administrator or a tenant administrator of this tenant.',
      });
    if (this.clsService.get('serviceAccount') || !this.runTraceAccess) {
      throw forbidden();
    }
    if (!activeTenantId) {
      throw new NotFoundException('Run not found');
    }
    await this.runTraceAccess.assertCanTrace({ user: this.clsService.get('user'), serviceAccount: undefined, tenantId: activeTenantId });
    const runId = scope.slice(AuthController.WORKFLOW_RUN_TRACE_SCOPE_PREFIX.length);
    try {
      await this.workflowRunService.getRun(activeTenantId, runId);
    } catch (error) {
      if (!this.isLookupMiss(error)) {
        this.logger.error({ message: 'Stream-ticket workflow run (trace) lookup failed', error, runId });
        throw error;
      }
      if (await this.agentRunExists(activeTenantId, runId)) {
        return;
      }
      throw new NotFoundException('Run not found');
    }
  }

  /**
   * TASK-1114 — an AGENT run (`kind = AGENT`) of this tenant. `getRun` reads workflow session keys,
   * which never match an agent run; asked only after the audience check, tenant-scoped, so a foreign
   * id stays the house 404 (same lookup as `WorkflowRunTraceController`).
   */
  private async agentRunExists(tenantId: string, runId: string): Promise<boolean> {
    let agentRuns: AgentRunService | undefined;
    try {
      agentRuns = this.moduleRef?.get(AgentRunService, { strict: false });
    } catch {
      // swallow-ok: no AgentModule in this Nest context ⇒ no agent runs to trace.
      return false;
    }
    return agentRuns ? (await agentRuns.findTraceableRun(tenantId, runId)) !== null : false;
  }

  /** Scope prefix for DNA generation job SSE tickets (`dna_job:<jobId>`). */
  private static readonly DNA_JOB_SCOPE_PREFIX = 'dna_job:';

  /**
   * Finding H-02 — mint-time ownership for `dna_job:<jobId>`.
   *
   * The scope string `dna_job:<id>` does NOT encode which surface the ticket
   * will be used on: the SAME scope authenticates the clinician's own
   * `dna-writing-styles/jobs/:jobId/stream` and the admin console's
   * `admin/dna-writing-styles/jobs/:jobId/stream`. Applying only the doctor
   * rule here made the admin SSE route unmintable — and therefore dead — for
   * the one consumer that has it (an admin can read the job over HTTP but
   * could never open its stream).
   *
   * So the mint is the UNION of the two surface rules — allow when EITHER
   *   (a) the caller is the owning clinician (payload `doctorId`/`userId`), OR
   *   (b) the caller's active tenant matches the job's `tenantId` AND the
   *       caller holds `manage:DnaWritingStyleReport`, the ability the admin
   *       route itself requires.
   * Anything else is denied, still 404-over-403.
   *
   * This is safe because MINT IS THE COARSE GATE AND THE ROUTE IS THE PRECISE
   * ONE: `streamDnaJobStatus` re-asserts the surface-specific rule on every
   * emission with the ticket-restored CLS identity, so a ticket minted under
   * (b) still cannot open the DOCTOR route for a job the caller does not own,
   * and neither arm crosses a tenant. Never weaken that route assertion to
   * compensate for anything here.
   *
   * Both arms delegate to the SAME `getDnaJobStatus` assertion the routes use,
   * so mint and consume can never disagree about who owns a job — including
   * its fail-closed treatment of a legacy payload with no owner fields.
   * Non-`dna_job` scopes pass through untouched.
   */
  private async assertDnaJobScopeOwnership(scope: string, activeTenantId: string | null, callerUserId: string): Promise<void> {
    if (!scope?.startsWith(AuthController.DNA_JOB_SCOPE_PREFIX)) {
      return;
    }
    const jobId = scope.slice(AuthController.DNA_JOB_SCOPE_PREFIX.length);
    if (!jobId || !this.dnaQueue) {
      throw new NotFoundException('Job not found');
    }

    // (a) owning clinician — tenant AND doctor must match.
    try {
      await getDnaJobStatus(this.dnaQueue, jobId, { tenantId: activeTenantId, doctorId: callerUserId });
      return;
    } catch (error) {
      // A 4xx (missing job, not the owner) falls through to the admin arm; a queue outage does not.
      if (!this.isLookupMiss(error)) {
        this.logger.error({ message: 'Stream-ticket DNA job lookup failed', error, jobId });
        throw error;
      }
    }

    // (b) tenant admin — tenant match plus the admin route's own ability.
    //
    // The ability is built HERE rather than read from CLS `userAbility`:
    // `UnifiedAuthGuard.handleJwtPostAuth` returns early for a route whose
    // required-permission list is empty, and `POST /auth/stream-ticket` is a
    // bare `@Authorize()` route — so CLS carries no ability on this path and a
    // CLS read would silently deny every admin. Fail closed if the engine is
    // unavailable.
    let ability: AppAbility;
    try {
      ability = await this.policyEngine.buildAbility({ userId: callerUserId, tenantId: activeTenantId ?? undefined });
    } catch (error) {
      // Still fails closed (the ticket is not minted) — but as an outage, not as a 404.
      this.logger.error({ message: 'Stream-ticket ability build failed', error, userId: callerUserId });
      throw error;
    }
    if (!ability.can('manage', 'DnaWritingStyleReport')) {
      throw new NotFoundException('Job not found');
    }
    try {
      // No `doctorId` — the admin surface's rule is tenant-only, exactly as
      // `DnaWritingStyleAdminController.jobAccess()` computes it.
      await getDnaJobStatus(this.dnaQueue, jobId, { tenantId: activeTenantId });
    } catch (error) {
      if (!this.isLookupMiss(error)) {
        this.logger.error({ message: 'Stream-ticket DNA job lookup failed (admin arm)', error, jobId });
        throw error;
      }
      throw new NotFoundException('Job not found');
    }
  }

  /**
   * A lookup that answered "there is no such row" (the repository's `DataNotFoundException`, or a
   * 4xx from a service that hides existence). Anything else is an outage and must be logged and
   * rethrown, never folded into the not-found path.
   */
  private isLookupMiss(error: unknown): boolean {
    return error instanceof DataNotFoundException || (error instanceof HttpException && error.getStatus() < 500);
  }

  /**
   * Finding H-02 — the ticket-scope REGISTRY, and it fails CLOSED.
   *
   * Before this, `issueStreamTicket` had a branch per known namespace and an
   * implicit "anything else is fine" default: a scope nobody had ever declared
   * was minted unchecked, and every new SSE route inherited that default until
   * somebody remembered to add a branch (which is exactly how `dna_job:` and
   * `text_task:` came to have none). The default is now DENY.
   *
   * The list mirrors the live `@StreamScope({ namespace })` declarations plus
   * the two WS namespaces that have no decorator (`stt_session`, `tts_session`).
   * `consultation_*` is admitted as a family because
   * `assertConsultationScopeOwnership` already ownership-checks every member,
   * known or future, fail-closed.
   *
   * `text_task:` is knowingly listed WITHOUT an ownership branch: closing it
   * needs an upstream change in `apps/text` and is tracked separately. Listing
   * it keeps it working and makes its debt explicit rather than invisible.
   *
   * Adding an SSE route means adding its namespace HERE (and, unless ownership
   * is enforced at consume time, a mint-time assertion above).
   */
  private static readonly KNOWN_SCOPE_NAMESPACES: ReadonlySet<string> = new Set([
    'dna_job',
    'workflow_run',
    // TASK-1038 E2 (fix 2) — the admin trace; ownership + audience asserted above.
    'workflow_run_trace',
    'transcription_job',
    'stt_session',
    'tts_session',
    // No mint-time ownership check yet — see the note above.
    'text_task',
    // TASK-1104 AC-9 — per-user notification inbox stream; own-id asserted at mint
    // (`assertUserNotificationsScopeIsOwn`).
    'user_notifications',
  ]);

  /**
   * TASK-1143 — the suffix must be the caller's working tenant (another tenant is a 404, for everyone,
   * so it answers nothing about that tenant), and the caller must pass the monitor's own gate (OD-4).
   * Machines stay out: a ticket restores a user. They present their own credential to the stream.
   */
  private async assertConsultationLiveScope(scope: string, activeTenantId: string | null): Promise<void> {
    const prefix = `${CONSULTATION_LIVE_TICKET_NAMESPACE}:`;
    if (!scope?.startsWith(prefix)) return;
    if (this.clsService.get('serviceAccount') || !this.consultationLiveAccess) {
      throw new ForbiddenException({
        code: CONSULTATION_LIVE_FORBIDDEN_CODE,
        message: 'This stream ticket is issued only to a signed-in administrator.',
      });
    }
    if (activeTenantId && scope.slice(prefix.length) !== activeTenantId) {
      throw new NotFoundException('Resource not found');
    }
    await this.consultationLiveAccess.assertCanMonitor({ user: this.clsService.get('user'), tenantId: activeTenantId });
  }

  /** TASK-1143 — the monitor's gate (OD-4) on a transcript ticket. A ticket restores a user, so machines stay out here too. */
  private async assertConsultationLiveTranscriptScope(scope: string, activeTenantId: string | null): Promise<void> {
    if (!scope?.startsWith(`${CONSULTATION_LIVE_TRANSCRIPT_TICKET_NAMESPACE}:`)) return;
    if (this.clsService.get('serviceAccount') || !this.consultationLiveAccess) {
      throw new ForbiddenException({
        code: CONSULTATION_LIVE_FORBIDDEN_CODE,
        message: 'This stream ticket is issued only to a signed-in administrator.',
      });
    }
    await this.consultationLiveAccess.assertCanMonitor({ user: this.clsService.get('user'), tenantId: activeTenantId });
  }

  /** Scope prefix for the per-user notification inbox stream (`user_notifications:<userId>`). */
  private static readonly USER_NOTIFICATIONS_SCOPE_PREFIX = 'user_notifications:';

  /** A `user_notifications:` ticket may name only the minting caller; anything else is a 404. */
  private static assertUserNotificationsScopeIsOwn(scope: string, callerId: string): void {
    if (!scope?.startsWith(AuthController.USER_NOTIFICATIONS_SCOPE_PREFIX)) return;
    if (scope.slice(AuthController.USER_NOTIFICATIONS_SCOPE_PREFIX.length) !== callerId) {
      throw new NotFoundException('Resource not found');
    }
  }

  /** Prefix admitting the ownership-checked `consultation_*` family. */
  private static readonly CONSULTATION_SCOPE_PREFIX = 'consultation_';

  private static assertKnownScopeNamespace(scope: string): void {
    const match = /^([a-z][a-z0-9_]*):(.+)$/.exec(scope ?? '');
    if (!match) {
      throw new NotFoundException('Resource not found');
    }
    const namespace = match[1];
    if (namespace.startsWith(AuthController.CONSULTATION_SCOPE_PREFIX)) {
      return;
    }
    if (!AuthController.KNOWN_SCOPE_NAMESPACES.has(namespace)) {
      throw new NotFoundException('Resource not found');
    }
  }

  /** Scope prefix for TTS duplex-WS tickets consumed by `TtsWsGateway` (`modules/speech/`). */
  private static readonly TTS_SESSION_SCOPE_PREFIX = 'tts_session:';

  /**
   * Bounded, character-restricted grammar for the `tts_session:` suffix. Covers
   * both shapes the SDK actually mints (`useTtsStream.ts`): a
   * `crypto.randomUUID()` and the `tts-<epochMs>-<rand>` fallback.
   */
  private static readonly TTS_SESSION_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;

  /**
   * **Option A ("document-and-assert")** — the recommendation
   * recorded in.
   *
   * WHAT THIS CHECKS: the scope is well-formed (`tts_session:` + a non-empty,
   * ≤128-char, `[A-Za-z0-9._-]` id) and the caller has an active tenant.
   *
   * WHAT IT DOES **NOT** CHECK, AND WHY: ownership. There is no server-side
   * TTS session resource to look up. Unlike STT — where `POST …/stream/session`
   * creates a real upstream session and records a binding — the TTS
   * `sessionId` is an opaque, CLIENT-CHOSEN string with no row, no Redis
   * binding, and no prior existence (`SpeechProxyController` exposes only
   * `synthesize` and `voices`; there is no session-create route). Each connect
   * calls `openBridge()`, which opens its OWN upstream socket keyed to that
   * socket's `Bridge` entry (`bridges: Map<WebSocket, Bridge>`), so two
   * connections sharing a `sessionId` get two independent bridges and neither
   * can see, steal, or displace the other's audio. A ticket minted here is
   * therefore always a ticket for a session that will only ever exist as the
   * minting caller's own socket — the ticket already carries their
   * userId/tenantId, is single-use, and expires in 30 seconds.
   *
   * THE TRIGGER THAT WOULD MAKE THIS INSUFFICIENT ( decision,
   * Option B): the moment TTS gains a server-side session resource — a route
   * that mints a sessionId and records a binding — this MUST become a real
   * ownership assertion mirroring `assertSttSessionScopeOwnership`, because at
   * that point there IS something to hijack. This method is the placeholder
   * that makes that dependency visible instead of leaving the prefix silently
   * unchecked.
   *
   * Rejection is a `NotFoundException` with the SAME message the
   * `stt_session` branch uses — no 403, and nothing that distinguishes
   * "malformed" from "not yours". Non-`tts_session` scopes pass through
   * untouched. Synchronous: it performs no I/O, precisely because there is
   * nothing to look up.
   */
  private assertTtsSessionScopeShape(scope: string, activeTenantId: string | null): void {
    if (!scope?.startsWith(AuthController.TTS_SESSION_SCOPE_PREFIX)) {
      return;
    }
    if (!activeTenantId) {
      throw new NotFoundException('Session not found');
    }
    const sessionId = scope.slice(AuthController.TTS_SESSION_SCOPE_PREFIX.length);
    if (!AuthController.TTS_SESSION_ID_PATTERN.test(sessionId)) {
      throw new NotFoundException('Session not found');
    }
  }

  @Post('revoke-impersonation')
  @HttpCode(HttpStatus.OK)
  @Authorize()
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Revoke the current impersonation token' })
  @ApiResponse({ status: 200, description: 'Impersonation token revoked', type: RevokeImpersonationResponse })
  @ApiResponse({ status: 400, description: 'Caller is not currently impersonating' })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async revokeImpersonation(@Request() req: any): Promise<RevokeImpersonationResponse> {
    const user = this.clsService.get('user');
    if (!user) {
      throw new UnauthorizedException('User not found in context');
    }

    // Only an actively-impersonated token may be revoked.
    if (!user.impersonatedBy) {
      throw new BadRequestException('Not currently impersonating');
    }

    // Actually revoke the JWT by adding its jti to the
    // Redis-backed revocation set. JwtStrategy.validate consults this set
    // on every subsequent request so the revoked token fails at the very
    // next request.
    if (user.jti) {
      await this.jwtRevocationService.revoke(user.jti, user.exp);
    }

    await this.authService.trackAuthentication(user.id, {
      ip: req.ip || '127.0.0.1',
      userAgent: req.headers['user-agent'] || 'Unknown',
      endpoint: '/auth/revoke-impersonation',
      method: 'POST',
    });

    // Explicit IMPERSONATION stop bracket (mirrors the START in
    // impersonate()). `user.impersonatedBy` is guaranteed by the guard
    // above. Fire-and-forget audit side-channel.
    this.eventEmitter?.emit(EventTypes.UserAuthenticated, {
      userId: user.impersonatedBy,
      impersonatedUserId: user.id,
      phase: 'STOP',
      endpoint: '/auth/revoke-impersonation',
      method: 'POST',
      ip: req.ip || '127.0.0.1',
      userAgent: req.headers['user-agent'] || 'Unknown',
      timestamp: new Date(),
    });

    // Dedicated, semantically named end event (in addition to
    // the legacy bracket above) so audit consumers get a precise signal.
    this.eventEmitter?.emit(ImpersonationEvents.Ended, {
      adminId: user.impersonatedBy,
      targetUserId: user.id,
      success: true,
      endpoint: '/auth/revoke-impersonation',
      method: 'POST',
      ip: req.ip || '127.0.0.1',
      userAgent: req.headers['user-agent'] || 'Unknown',
      timestamp: new Date(),
    } satisfies ImpersonationEventPayload);

    // Forced audit row for the lifecycle END, symmetric with the
    // USER_IMPERSONATION_STARTED row minted by AdminImpersonationController.
    // The impersonation token always carries
    // the resolved tenant, so CLS attribution is correct here.
    this.eventEmitter?.emit(SysEventType.ResourceViewed, {
      responsibleEntityId: user.impersonatedBy,
      responsibleIp: req.ip || '127.0.0.1',
      resourceType: ResourceType.User,
      resourceId: user.id,
      correlationId: this.clsService.get('correlationId') ?? undefined,
      tenantId: this.clsService.get('tenantId') ?? user.tenantId ?? undefined,
      forceAuditLog: true,
      data: {
        action: 'USER_IMPERSONATION_ENDED',
        impersonatorUserId: user.impersonatedBy,
        targetUserId: user.id,
        tenantId: this.clsService.get('tenantId') ?? user.tenantId ?? null,
        endedAt: new Date().toISOString(),
      },
    });
    return { success: true };
  }

  /**
   * Get user roles from database.
   *
   * Delegates to `UserRoleAssignmentService`
   * which performs the `include: { Role: true }` join behind a typed
   * application-service boundary. Returned shape preserves the legacy
   * (`{ id, name, permissions? }`) contract `getUserPermissions` consumes.
   */
  private async getUserRoles(userId: string) {
    return this.userRoleAssignmentService.findActiveRolesForUser(userId);
  }

  /**
   * Get user permissions from roles
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private async getUserPermissions(roles: any[]): Promise<string[]> {
    const permissions = new Set<string>();

    for (const role of roles) {
      if (role.permissions && Array.isArray(role.permissions)) {
        role.permissions.forEach((permission: string) => permissions.add(permission));
      }
    }

    return Array.from(permissions);
  }

  /**
   * Resolve the login tenant by key, or by id when the value is a UUID (BUG-024 OD-1 — the
   * tenant detail screen shows both, and the id is the easy one to paste). Validates existence and
   * enabled status. `findFirst` THROWS on a miss: a miss is `400 Invalid or disabled tenant`
   * (reachable only after a valid password, OD-2), an outage is 503 — never the generic 401.
   */
  private async resolveTenant(tenantKey: string, onFailure: (reason: string) => void): Promise<{ id: string; key: string }> {
    let tenant: { id: string } | null;
    try {
      tenant = await this.tenantRepository.findFirst({
        filters: {
          ...(isUuidIdentifier(tenantKey) ? { id: tenantKey } : { key: tenantKey }),
          resourceStatus: { equals: ResourceStatusType.ENABLED },
        },
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any);
    } catch (error) {
      if (!this.isLookupMiss(error)) {
        onFailure('tenant_lookup_failed');
        this.logger.error({ message: 'Login tenant lookup failed', error });
        throw new ServiceUnavailableException('Authentication is temporarily unavailable');
      }
      tenant = null;
    }

    if (!tenant) {
      onFailure('tenant_not_found');
      throw new BadRequestException('Invalid or disabled tenant');
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { id: tenant.id, key: (tenant as any).key ?? tenantKey };
  }
}
