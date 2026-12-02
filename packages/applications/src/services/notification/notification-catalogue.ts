// TASK-1104 OD-2 / AC-11 — the FIXED copy of every system-produced notification.
//
// `title` is a PLAINTEXT column that flows into sys-events, audit and webhooks, so it is product copy
// from this catalogue and never carries a patient name, an MRN/UHID or note text. The body
// (`messageText`) is fixed copy too and is Vault-encrypted at rest; the only patient-derived value a
// notification may carry is the optional display name in the encrypted `messageContent`.
//
// Copy, not configuration: no tenant would supply a different value, and localisation is the client's.
import { NotificationCategory, NotificationType } from '@arcaai/domains';

export interface NotificationCatalogueEntry {
  title: string;
  body: string;
  type: NotificationType;
}

export const NOTIFICATION_CATALOGUE: Readonly<Record<Exclude<NotificationCategory, 'GENERAL'>, NotificationCatalogueEntry>> = {
  [NotificationCategory.NOTE_READY]: {
    title: 'Case note ready',
    body: 'The case note for this consultation is ready to review.',
    type: NotificationType.LINK,
  },
  [NotificationCategory.NOTE_FAILED]: {
    title: 'Case note could not be generated',
    body: 'The case note for this consultation could not be generated. Open the consultation to try again.',
    type: NotificationType.LINK,
  },
  [NotificationCategory.GATE_ABANDONED]: {
    title: 'Consultation awaiting review',
    body: 'This consultation reached its review deadline with no clinician sign-off. It stays open for approval.',
    type: NotificationType.ACTION,
  },
  // TASK-1166 AC-E4 — the endpoint, the action, the reason and who acted travel in `data` (the title is plaintext).
  [NotificationCategory.AI_PROVIDER]: {
    title: 'The platform acted on one of your AI endpoints',
    body: 'A platform administrator changed one of your AI provider endpoints. Open it to see what changed, why, and who acted.',
    type: NotificationType.ACTION,
  },
  // TASK-1182 OD-11 — the lineages, versions and refusal codes travel in `data` (ids and codes only).
  [NotificationCategory.VERSION_CASCADE_HELD]: {
    title: 'Some agents or workflows were not updated',
    body: 'Your approval or activation created new versions, but some were held for review or could not be published. Open the details to see which ones and why.',
    type: NotificationType.ACTION,
  },
  // TASK-1188 G1 (P1-OD-4) — an Alertmanager `page`/`ticket` alert for a platform admin. The alert name,
  // severity, summary, namespace, service and firing/resolved status travel in `data` (operational, non-PHI).
  [NotificationCategory.PLATFORM_ALERT]: {
    title: 'Platform alert',
    body: 'A platform monitoring alert needs attention. Open it to see the alert, the affected service and whether it has resolved.',
    type: NotificationType.ACTION,
  },
};

/** The catalogue entry of a system category, or `null` for GENERAL (whose title is the caller's). */
export function notificationCatalogueEntry(category: NotificationCategory): NotificationCatalogueEntry | null {
  return category === NotificationCategory.GENERAL ? null : NOTIFICATION_CATALOGUE[category];
}
