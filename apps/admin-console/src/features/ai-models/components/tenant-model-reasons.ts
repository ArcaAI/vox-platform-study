/**
 * The catalogue's `usable: false` machine reasons, in the words a hospital admin reads. An unknown code is shown
 * as it arrives rather than hidden behind a generic message.
 */
export const TASK_REASON_TEXT: Record<string, string> = {
  'not-in-plan': 'Your plan does not include this model.',
  'model-opted-out': 'Switched off for your hospital.',
  'provider-opted-out': 'Switched off with its provider.',
  'weights-not-available': 'Its files are not on the server yet.',
  'no-enabled-connection': 'Its provider is turned off.',
  'credential-missing': 'Its provider needs a key.',
  'platform-credential-not-entitled': 'Not included in your plan. Add your own key.',
  'connection-resolver-unavailable': 'Providers are unavailable right now.',
};
