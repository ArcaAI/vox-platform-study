import { GatewayError } from '@/shared/api';

/**
 * The machine-readable code of a gateway refusal. Personalization refusals carry `{ code, message }`
 * in the body, which `GatewayError.details` keeps; `GatewayError.code` is only the Nest error name.
 */
export function gatewayErrorCode(error: unknown): string | null {
  if (!(error instanceof GatewayError)) return null;
  const details = error.details as { code?: unknown } | undefined;
  return typeof details?.code === 'string' ? details.code : null;
}
