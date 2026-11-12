import { CanActivate, ExecutionContext, ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ClsService } from 'nestjs-cls';
import { PolicyEngine, AppAbility } from './policy.engine';
import { IActiveUserContext } from '../interfaces';

/**
 * TASK-1180 TS-7: this guard does not log its rejections. It attaches the
 * reason to the exception it throws, under the global-registry symbol the
 * gateway's terminal filter (`apps/api/src/filters/failure-log.ts`) reads, and
 * that filter writes the ONE failure line (same pattern as `UnifiedAuthGuard`).
 * Non-enumerable, so it never reaches a response body.
 */
const FAILURE_LOG_CONTEXT = Symbol.for('hope.failureLogContext');

function withFailureLog<E>(err: E, ctx: Record<string, unknown>): E {
  if (err !== null && typeof err === 'object') {
    const previous = (err as Record<symbol, Record<string, unknown> | undefined>)[FAILURE_LOG_CONTEXT] ?? {};
    Object.defineProperty(err, FAILURE_LOG_CONTEXT, { value: { ...previous, ...ctx }, enumerable: false, configurable: true, writable: true });
  }
  return err;
}

/** The route TEMPLATE, never the URL (which carries the query string and raw ids; TS-8). */
function routeOf(request: { route?: { path?: unknown } } | undefined): string {
  const path = request?.route?.path;
  return typeof path === 'string' && path.length > 0 ? path : '<unmatched>';
}

/**
 * Metadata key for required permissions
 */
export const REQUIRED_PERMISSIONS_KEY = 'required_permissions';

/**
 * Metadata key for skipping authorization
 */
export const SKIP_AUTH_KEY = 'skip_auth';

/**
 * Metadata key for permission mode (AND or OR)
 */
export const PERMISSION_MODE_KEY = 'permission_mode';

/**
 * Permission mode - determines how multiple permissions are evaluated
 * - AND: All permissions must be satisfied (default)
 * - OR: At least one permission must be satisfied
 */
export type PermissionMode = 'AND' | 'OR';

/**
 * Required permission structure
 */
export interface RequiredPermission {
  action: string;
  subject: string;
}

/**
 * Authorization result for a single permission check
 */
interface PermissionCheckResult {
  permission: RequiredPermission;
  allowed: boolean;
}

/**
 * AuthorizationGuard - Enforces policy-based access control
 *
 * This guard:
 * 1. Checks if route is public (skip auth)
 * 2. Extracts required permissions from decorator metadata
 * 3. Builds user's CASL ability via PolicyEngine
 * 4. Verifies user has required permissions based on mode (AND/OR)
 * 5. Stores ability in context for service layer use
 *
 * @example
 * ```typescript
 * @Controller('users')
 * export class UsersController {
 *   // Requires read permission on User (AND is default)
 *   @Get()
 *   @Authorize(['read', 'User'])
 *   findAll() { ... }
 *
 *   // Requires BOTH read:User AND read:Tenant
 *   @Get(':id/details')
 *   @Authorize(['read', 'User'], ['read', 'Tenant'])
 *   getDetails() { ... }
 *
 *   // Requires EITHER manage:User OR read:AuditLog
 *   @Get(':id/sensitive')
 *   @AuthorizeAny(['manage', 'User'], ['read', 'AuditLog'])
 *   getSensitive() { ... }
 * }
 * ```
 */
@Injectable()
export class AuthorizationGuard implements CanActivate {
  private readonly logger = new Logger(AuthorizationGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly policyEngine: PolicyEngine,
    private readonly cls: ClsService<IActiveUserContext>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    // Check if auth is skipped (public routes)
    const skipAuth = this.reflector.getAllAndOverride<boolean>(SKIP_AUTH_KEY, [context.getHandler(), context.getClass()]);

    if (skipAuth) {
      return true;
    }

    // Get required permissions from decorator
    const required = this.reflector.getAllAndOverride<RequiredPermission[]>(REQUIRED_PERMISSIONS_KEY, [context.getHandler(), context.getClass()]);

    // Deny by default on admin/* routes when no explicit permissions are
    // declared — an empty required-permissions list must never auto-allow
    // any authenticated user.
    if (!required || required.length === 0) {
      const httpRequest = context.switchToHttp().getRequest();
      const path: string | undefined = httpRequest?.url;
      const isAdminRoute = typeof path === 'string' && /^\/(api\/v\d+\/)?admin\//.test(path);

      if (isAdminRoute) {
        throw withFailureLog(new ForbiddenException('Admin routes require an explicit permission decorator.'), {
          reason: 'admin_route_without_permission_decorator',
          route: routeOf(httpRequest),
        });
      }
      return true;
    }

    // Get permission mode (AND or OR)
    const mode = this.reflector.getAllAndOverride<PermissionMode>(PERMISSION_MODE_KEY, [context.getHandler(), context.getClass()]) || 'AND';

    // Get user from context
    const user = this.cls.get('user');
    const request = context.switchToHttp().getRequest();
    const method = request?.method;
    const route = routeOf(request);

    if (!user) {
      throw withFailureLog(new ForbiddenException('Authentication required'), { reason: 'no_user_in_context', route });
    }

    // Build ability using PolicyEngine
    let ability: AppAbility;
    try {
      ability = await this.policyEngine.buildAbility({
        userId: user.id,
        tenantId: user.tenantId || undefined,
        params: request.params,
      });
    } catch (error) {
      // A 403 to the caller, but a server-side failure: the one line stays at `error`, with the original error.
      throw withFailureLog(new ForbiddenException('Authorization failed'), { reason: 'ability_build_failed', level: 'error', error, route });
    }

    // Store ability in request and CLS context for later use
    request.ability = ability;
    this.cls.set('userAbility', ability);

    // Check all permissions and collect results
    const results: PermissionCheckResult[] = required.map((permission) => ({
      permission,
      allowed: ability.can(permission.action, permission.subject),
    }));

    // Evaluate based on mode
    const allowed = mode === 'AND' ? results.every((r) => r.allowed) : results.some((r) => r.allowed);

    if (!allowed) {
      const denied = results.filter((r) => !r.allowed);
      const message = this.buildDeniedMessage(mode, required, denied);

      throw withFailureLog(new ForbiddenException(message), {
        reason: 'permission_denied',
        route,
        mode,
        requiredPermissions: required.map((p) => `${p.action}:${p.subject}`),
        deniedPermissions: denied.map((d) => `${d.permission.action}:${d.permission.subject}`),
      });
    }

    this.logger.debug({
      message: 'Access granted',
      userId: user.id,
      tenantId: user.tenantId,
      method,
      route,
      mode,
      permissions: required.map((p) => `${p.action}:${p.subject}`),
    });

    return true;
  }

  /**
   * Build a user-friendly error message for denied access
   */
  private buildDeniedMessage(mode: PermissionMode, required: RequiredPermission[], denied: PermissionCheckResult[]): string {
    if (mode === 'AND') {
      // For AND mode, show which specific permissions are missing
      const missing = denied.map((d) => `${d.permission.action}:${d.permission.subject}`);
      return `Missing permissions: ${missing.join(', ')}`;
    } else {
      // For OR mode, show all required permissions (user needs at least one)
      const all = required.map((p) => `${p.action}:${p.subject}`);
      return `Requires at least one of: ${all.join(', ')}`;
    }
  }
}
