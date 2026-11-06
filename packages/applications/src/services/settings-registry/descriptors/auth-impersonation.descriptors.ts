import { SettingDescriptor } from '../registry.types';

// BUG-103 (OD-1) — an act-as token stays short-lived, and is renewed while the operator's session
// lives. This is the ceiling on the whole impersonation, however many renewals it took.

export const AUTH_IMPERSONATION_MAX_SESSION_MINUTES_KEY = 'auth.impersonation.maxSessionMinutes';
export const AUTH_IMPERSONATION_MAX_SESSION_MINUTES_DEFAULT = 480;

export const AUTH_IMPERSONATION_SETTINGS: SettingDescriptor[] = [
  {
    key: AUTH_IMPERSONATION_MAX_SESSION_MINUTES_KEY,
    tier: 'global-kv',
    dataType: 'number',
    sensitivity: 'internal',
    maxScope: 'system',
    editableBy: 'GlobalSetting',
    globalOnly: true,
    failMode: 'open-to-default',
    category: 'Impersonation',
    label: 'Maximum impersonation length (minutes)',
    description:
      'How long one impersonation may last across all its renewals. Past this the act-as token is no longer renewed and the operator must impersonate again. Default 480 minutes (8 hours). Consumed by `POST auth/impersonate/renew`.',
    default: AUTH_IMPERSONATION_MAX_SESSION_MINUTES_DEFAULT,
  },
];
