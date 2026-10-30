/**
 * TASK-1102 — field encryption for `DnaHouseStyle` (style text + redaction rules).
 *
 * Mirrors `DnaWritingStyleReportRepository.encryption.ts`: both payloads are Vault-Transit
 * ciphertext under the PHI key, sharing one `keyVersion` column. It lives here rather than as a
 * repository sibling because `packages/domains` is not this lane's to edit; the primitives are
 * re-stated (not imported) because `@arcaai/domains` deliberately does not export its
 * `field-encryption` module through the barrel.
 */
import type { DnaHouseStyleEntity } from '@arcaai/domains';

/** The structural subset of `SecretsService` used here (the same shape `field-encryption` takes). */
export interface HouseStyleSecrets {
  encrypt(plaintext: Buffer, keyName?: string): Promise<string>;
  decrypt(ciphertext: string, keyName?: string): Promise<Buffer>;
  getPhiTransitKeyName?(): string | undefined;
}

/** The PHI Transit key's default name — must equal `PHI_TRANSIT_KEY` in `@arcaai/domains`. */
const PHI_TRANSIT_KEY = 'hope-phi';

const keyName = (secrets: HouseStyleSecrets): string => secrets.getPhiTransitKeyName?.() ?? PHI_TRANSIT_KEY;

function keyVersionOf(ciphertext: string): number {
  const parts = ciphertext.split(':');
  if (parts.length < 3 || parts[1].length < 2 || parts[1][0] !== 'v') return 1;
  const n = parseInt(parts[1].slice(1), 10);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

async function encryptString(secrets: HouseStyleSecrets, plaintext: string): Promise<{ ciphertext: Buffer; keyVersion: number }> {
  const ct = await secrets.encrypt(Buffer.from(plaintext, 'utf8'), keyName(secrets));
  return { ciphertext: Buffer.from(ct, 'utf8'), keyVersion: keyVersionOf(ct) };
}

async function decryptString(secrets: HouseStyleSecrets, ciphertext: Buffer | Uint8Array | null | undefined): Promise<string | null> {
  if (!ciphertext || ciphertext.length === 0) return null;
  const plaintext = await secrets.decrypt(Buffer.from(ciphertext).toString('utf8'), keyName(secrets));
  return plaintext.toString('utf8');
}

/**
 * Encrypt the transient `styleText` / `redactionRules` into their ciphertext columns. A field set
 * to `null` clears its ciphertext; a field left `undefined` is not touched. Mutates the entity
 * through its setters (change-tracked); the caller persists.
 */
export async function encryptHouseStyleFields(
  entity: DnaHouseStyleEntity,
  secrets: HouseStyleSecrets,
  fields: { styleText?: string | null; redactionRules?: Record<string, unknown> | null },
): Promise<void> {
  let keyVersion: number | null = null;

  if (fields.styleText !== undefined) {
    if (fields.styleText === null || fields.styleText === '') {
      entity.encryptedStyleText = null;
    } else {
      const encrypted = await encryptString(secrets, fields.styleText);
      entity.encryptedStyleText = encrypted.ciphertext;
      keyVersion = encrypted.keyVersion;
    }
  }

  if (fields.redactionRules !== undefined) {
    if (fields.redactionRules === null) {
      entity.encryptedRedactionRules = null;
    } else {
      const encrypted = await encryptString(secrets, JSON.stringify(fields.redactionRules));
      entity.encryptedRedactionRules = encrypted.ciphertext;
      keyVersion = encrypted.keyVersion;
    }
  }

  if (keyVersion !== null) entity.keyVersion = keyVersion;
}

/** Decrypt both payloads. Throws on a Vault failure; the caller decides the posture. */
export async function decryptHouseStyleFields(
  entity: Pick<DnaHouseStyleEntity, 'encryptedStyleText' | 'encryptedRedactionRules'>,
  secrets: HouseStyleSecrets,
): Promise<{ styleText: string | null; redactionRules: unknown | null }> {
  const styleText = await decryptString(secrets, entity.encryptedStyleText);
  const rawRules = await decryptString(secrets, entity.encryptedRedactionRules);
  return { styleText, redactionRules: rawRules === null ? null : (JSON.parse(rawRules) as unknown) };
}
