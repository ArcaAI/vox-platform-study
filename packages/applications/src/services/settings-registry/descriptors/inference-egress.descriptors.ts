// TASK-1150 — which private hosts one tenant's self-hosted endpoints may reach.
//
// A tenant's endpoint is public HTTPS by default (OD-10): `public_only` refuses a name that
// resolves to a private address, and refuses http. This list is the one widening. An entry lets
// that host resolve to RFC 1918 and use http; loopback, link-local and metadata stay refused.
//
// SCOPE: `maxScope: 'tenant'` + `globalOnly: true`. The party it constrains is the tenant, so only
// a platform admin writes it, one tenant at a time. Unlike `mcp.egress.allowedHosts` the answer is
// different per tenant: a private address is reachable only from the deployment that peered with
// that one tenant's network.
//
// FAIL MODE: `closed`. An unreadable list is an empty list, never an open one. The readers are
// the connection write path and Test connection; `apps/text`, `apps/stt` and `apps/tts` receive
// the value on the override entry as `egress_allowed_private_hosts`, a comma-separated string.

import { SettingDescriptor } from '../registry.types';

export const INFERENCE_EGRESS_ALLOWED_PRIVATE_HOSTS_KEY = 'inference.egress.allowedPrivateHosts';

export const INFERENCE_EGRESS_SETTINGS: SettingDescriptor[] = [
  {
    key: INFERENCE_EGRESS_ALLOWED_PRIVATE_HOSTS_KEY,
    tier: 'global-kv',
    dataType: 'string[]',
    sensitivity: 'internal',
    maxScope: 'tenant',
    editableBy: 'GlobalSetting',
    globalOnly: true,
    failMode: 'closed',
    category: 'Security',
    label: 'Tenant self-hosted inference: approved private hosts',
    description:
      'Exact hostnames a tenant’s self-hosted inference endpoints may use even though they resolve to a private (RFC 1918) address, and which may use plain http. Set per tenant by a platform admin, after the network path to that tenant exists. Empty by default, which means public HTTPS only. Loopback, link-local, metadata and CGNAT addresses stay refused whatever this says.',
    validate: (value: unknown) => {
      if (!Array.isArray(value)) return 'The private-host allow-list must be an array of host strings.';
      for (const entry of value) {
        if (typeof entry !== 'string' || entry.trim() === '') return 'Every allow-list entry must be a non-empty host string.';
        const host = entry.trim().toLowerCase();
        // A comma too: the value travels to the Python services as one comma-separated string.
        if (/[:/@?#,]/.test(host) && !host.startsWith('[')) {
          return `Allow-list entry '${entry}' must be a single bare host: no scheme, port, path, credentials, or comma.`;
        }
        // The guard matches exact hostnames only, so a pattern would silently match nothing.
        if (host.includes('*') || host.startsWith('.')) {
          return `Allow-list entry '${entry}' must be an exact hostname. Patterns are not supported here.`;
        }
      }
      return undefined;
    },
    default: [],
  },
];
