// TASK-1184 W10b (F-E6-3, lab E-6 §6.3) — what the gateway's `/health/ready` tolerates before it
// takes the pod out of rotation.
//
// E-6 (Profile M, Valkey Sentinel): on one gateway pod the stream-ticket store's Redis client stayed
// disconnected for minutes after each failover while the pod stayed Ready, so Traefik kept sending
// it a third of all session creates and resumes, and 92–98 of 300 creates per case failed with
// "Stream ticket store is unavailable". The ticket store is its own cache connection, so the W8 F7
// readiness PING (on a different connection) never saw it. Readiness now also fails while the ticket
// store has been down for longer than this grace. Liveness never looks at it: a real Redis outage
// must drain pods, not restart them.
//
// Read by the GATEWAY about itself, so not `consumedBy`.

import { SettingDescriptor } from '../registry.types';

/** The governed time (ms) the ticket store may be down before the gateway reports not ready. */
export const GATEWAY_READINESS_TICKET_STORE_GRACE_MS_KEY = 'gatewayReadiness.ticketStoreGraceMs';

/**
 * Above a healthy Sentinel failover (E-6: switch 7.5–7.9 s, client writes back within 15 s), so an
 * ordinary failover does not drain every gateway on this check; far below the minutes E-6 lost.
 */
export const GATEWAY_READINESS_TICKET_STORE_GRACE_MS_DEFAULT = 15_000;

/** At least three readiness probes (1 s apart); at most two minutes of refused creates. */
const TICKET_STORE_GRACE_MS_RANGE = { min: 3_000, max: 120_000 } as const;

function ticketStoreGraceProblem(value: unknown): string | void {
  const { min, max } = TICKET_STORE_GRACE_MS_RANGE;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    return `Must be a whole number of milliseconds from ${min} to ${max}.`;
  }
}

export const GATEWAY_READINESS_SETTINGS: SettingDescriptor[] = [
  {
    key: GATEWAY_READINESS_TICKET_STORE_GRACE_MS_KEY,
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'GlobalSetting',
    globalOnly: true,
    // A probe budget, not a selection: an unwritten or unreadable row keeps the default.
    failMode: 'open-to-default',
    validate: ticketStoreGraceProblem,
    category: 'Service Runtime',
    label: 'Gateway readiness: ticket store grace (ms)',
    description:
      'How long the gateway`s stream-ticket store may be unreachable before `/health/ready` answers 503, so the pod ' +
      'leaves the load balancer and session creates and resumes go to a healthy gateway. Above a normal Sentinel ' +
      'failover (the default 15 000 rides one out); liveness never looks at it. Read on every readiness probe. ' +
      '3 000–120 000.',
    default: GATEWAY_READINESS_TICKET_STORE_GRACE_MS_DEFAULT,
  },
];
