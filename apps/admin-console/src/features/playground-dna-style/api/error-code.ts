import { GatewayError } from '@/shared/api';

/** The machine-readable code of a gateway refusal (`{ code, message }` body), else null. */
export function gatewayErrorCode(error: unknown): string | null {
  if (!(error instanceof GatewayError)) return null;
  const details = error.details as { code?: unknown } | undefined;
  return typeof details?.code === 'string' ? details.code : null;
}
