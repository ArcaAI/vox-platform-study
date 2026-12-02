import type { ActionCredential, ActionTier, HopeAction, ManifestRoute } from './types.js';

const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);

const PLATFORM_SUBJECT = 'all';

/**
 * A route is platform-only when satisfying it requires the platform-wide
 * `all` subject. OR-mode routes that also name a tenant subject stay visible
 * to a tenant admin, because that subject is enough on its own.
 */
export function actionTier(route: ManifestRoute): ActionTier {
  const permissions = route.requiredPermissions ?? [];
  if (permissions.length === 0) return 'tenant';

  const subjects = permissions.map((pair) => pair[1]);
  const mode = route.permissionMode === 'OR' ? 'OR' : 'AND';
  if (subjects.every((subject) => subject === PLATFORM_SUBJECT)) return 'platform';
  if (mode === 'AND' && subjects.includes(PLATFORM_SUBJECT)) return 'platform';
  return 'tenant';
}

export function actionArea(svcScopes: readonly string[], apiKeyScopes: readonly string[]): string {
  const scope = svcScopes[0] ?? apiKeyScopes[0] ?? 'unknown';
  const parts = scope.split(':');
  if (parts[0] === 'svc' && parts[1] === 'admin') return parts[2] || 'admin';
  if (parts[0] === 'svc') return parts[1] || 'svc';
  return parts[0] || 'unknown';
}

function actionId(method: string, path: string): string {
  const slug = path
    .replace(/^\/api\/v1\//, '')
    .replace(/[{}]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .toLowerCase();
  return `${method.toLowerCase()}_${slug}`;
}

function acceptsServiceAccount(route: ManifestRoute): boolean {
  return route.forbidServiceAccount !== true && (route.svcScopes?.length ?? 0) > 0;
}

function acceptsApiKey(route: ManifestRoute): boolean {
  return route.apiKeyForbidden !== true && (route.apiKeyScopes?.length ?? 0) > 0;
}

function credentialOf(serviceAccount: boolean, apiKey: boolean): ActionCredential {
  if (serviceAccount && apiKey) return 'both';
  if (serviceAccount) return 'service-account';
  return 'api-key';
}

/**
 * The machine-callable slice of the route manifest: no public routes, no
 * streams (a single JSON tool result cannot carry an SSE socket), and no
 * route that neither credential class may call.
 */
export function buildCatalog(routes: readonly ManifestRoute[]): HopeAction[] {
  const used = new Map<string, number>();
  const actions: HopeAction[] = [];

  for (const route of routes) {
    if (route.isPublic || route.apiExcluded) continue;
    if (!route.path.startsWith('/api/v1/')) continue;
    if (route.path.includes('/stream')) continue;
    if (!METHODS.has(route.method)) continue;

    const serviceAccount = acceptsServiceAccount(route);
    const apiKey = acceptsApiKey(route);
    if (!serviceAccount && !apiKey) continue;

    const method = route.method as HopeAction['method'];
    let id = actionId(method, route.path);
    const seen = used.get(id) ?? 0;
    if (seen > 0) id = `${id}_${route.handler}`;
    used.set(actionId(method, route.path), seen + 1);

    const svcScopes = serviceAccount ? [...(route.svcScopes ?? [])] : [];
    const apiKeyScopes = apiKey ? [...(route.apiKeyScopes ?? [])] : [];

    actions.push({
      id,
      method,
      path: route.path,
      controller: route.controller,
      handler: route.handler,
      area: actionArea(route.svcScopes ?? [], route.apiKeyScopes ?? []),
      tier: actionTier(route),
      credential: credentialOf(serviceAccount, apiKey),
      svcScopes,
      apiKeyScopes,
      requiresIfMatch: route.requiresIfMatch === true,
      permissions: (route.requiredPermissions ?? []).map((pair) => `${pair[0]}:${pair[1]}`),
      permissionMode: route.permissionMode === 'OR' ? 'OR' : 'AND',
    });
  }

  actions.sort((left, right) => left.id.localeCompare(right.id));
  return actions;
}
