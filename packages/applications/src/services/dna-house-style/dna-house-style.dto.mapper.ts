import type { DnaHouseStyleEntity } from '@arcaai/domains';

import { DnaHouseStyleContentResponse, DnaHouseStyleResponse } from './dto';

const iso = (value: Date | string | null | undefined): string => (value ? new Date(value).toISOString() : new Date(0).toISOString());
const present = (value: Buffer | Uint8Array | null | undefined): boolean => !!value && value.length > 0;

export class DnaHouseStyleDtoMapper {
  /** Metadata only — never the text or the rules. */
  static toResponse(entity: DnaHouseStyleEntity): DnaHouseStyleResponse {
    return {
      id: entity.id,
      tenantId: entity.tenantId,
      scope: entity.scope,
      departmentId: entity.departmentId ?? null,
      name: entity.name,
      isActive: entity.isActive,
      hasStyleText: present(entity.encryptedStyleText) || !!entity.styleText,
      hasRedactionRules: present(entity.encryptedRedactionRules) || !!entity.redactionRules,
      version: entity.version,
      createdAt: iso(entity.createdAt),
      updatedAt: iso(entity.updatedAt),
      createdBy: entity.createdBy ?? null,
      updatedBy: entity.updatedBy ?? null,
    };
  }

  static toContentResponse(
    entity: DnaHouseStyleEntity,
    content: { styleText: string | null; redactionRules: Record<string, unknown> | null },
  ): DnaHouseStyleContentResponse {
    return { ...DnaHouseStyleDtoMapper.toResponse(entity), styleText: content.styleText, redactionRules: content.redactionRules };
  }
}
