/* eslint-disable unused-imports/no-unused-imports */
/* eslint-disable @typescript-eslint/no-unused-vars */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { BusinessException } from '@arcaai/exceptions';
import { BaseTenantEntity, IBaseTenantEntity, Secret } from '../../../common';
import * as Enums from '../../../enums';

/**
 * TASK-1102 (OD-8, OD-10) — a style profile owned by a DEPARTMENT or the TENANT (not a doctor).
 * Same encrypted payload as `DnaWritingStyleReport`: the plaintext `styleText` / `redactionRules`
 * are transient (repopulated by decrypt-on-read) and persisted ONLY as Vault-Transit ciphertext.
 * One ACTIVE row per owner is a partial unique index in the migration.
 */
export interface IDnaHouseStyleEntity extends IBaseTenantEntity {
  /** DEPARTMENT (departmentId set) | TENANT (departmentId null). */
  scope: Enums.PipelinePolicyScope;
  departmentId?: string | null;
  name: string;
  // Transient plaintext — never persisted.
  styleText?: string | null;
  redactionRules?: Record<string, unknown> | null;
  encryptedStyleText?: Buffer | null;
  encryptedRedactionRules?: Buffer | null;
  keyVersion?: number | null;
  isActive: boolean;
}

export class DnaHouseStyleEntity extends BaseTenantEntity {
  private _scope: IDnaHouseStyleEntity['scope'];
  private _departmentId?: IDnaHouseStyleEntity['departmentId'];
  private _name: IDnaHouseStyleEntity['name'];
  private _styleText?: IDnaHouseStyleEntity['styleText'];
  private _redactionRules?: IDnaHouseStyleEntity['redactionRules'];
  private _encryptedStyleText?: IDnaHouseStyleEntity['encryptedStyleText'];
  private _encryptedRedactionRules?: IDnaHouseStyleEntity['encryptedRedactionRules'];
  private _keyVersion?: IDnaHouseStyleEntity['keyVersion'];
  private _isActive: IDnaHouseStyleEntity['isActive'];

  constructor(init: IDnaHouseStyleEntity) {
    super(init);
    this._scope = init.scope;
    this._departmentId = init.departmentId;
    this._name = init.name;
    this._styleText = init.styleText;
    this._redactionRules = init.redactionRules;
    this._encryptedStyleText = init.encryptedStyleText;
    this._encryptedRedactionRules = init.encryptedRedactionRules;
    this._keyVersion = init.keyVersion;
    this._isActive = init.isActive ?? false;
  }

  get scope(): IDnaHouseStyleEntity['scope'] {
    return this._scope;
  }

  set scope(value: IDnaHouseStyleEntity['scope']) {
    this.setProperty('scope', value);
  }

  get departmentId(): IDnaHouseStyleEntity['departmentId'] {
    return this._departmentId;
  }

  set departmentId(value: IDnaHouseStyleEntity['departmentId']) {
    this.setProperty('departmentId', value);
  }

  get name(): IDnaHouseStyleEntity['name'] {
    return this._name;
  }

  set name(value: IDnaHouseStyleEntity['name']) {
    this.setProperty('name', value);
  }

  @Secret()
  get styleText(): IDnaHouseStyleEntity['styleText'] {
    return this._styleText;
  }

  set styleText(value: IDnaHouseStyleEntity['styleText']) {
    this.setProperty('styleText', value);
  }

  @Secret()
  get redactionRules(): IDnaHouseStyleEntity['redactionRules'] {
    return this._redactionRules;
  }

  set redactionRules(value: IDnaHouseStyleEntity['redactionRules']) {
    this.setProperty('redactionRules', value);
  }

  @Secret()
  get encryptedStyleText(): IDnaHouseStyleEntity['encryptedStyleText'] {
    return this._encryptedStyleText;
  }

  set encryptedStyleText(value: IDnaHouseStyleEntity['encryptedStyleText']) {
    this.setProperty('encryptedStyleText', value);
  }

  @Secret()
  get encryptedRedactionRules(): IDnaHouseStyleEntity['encryptedRedactionRules'] {
    return this._encryptedRedactionRules;
  }

  set encryptedRedactionRules(value: IDnaHouseStyleEntity['encryptedRedactionRules']) {
    this.setProperty('encryptedRedactionRules', value);
  }

  get keyVersion(): IDnaHouseStyleEntity['keyVersion'] {
    return this._keyVersion;
  }

  set keyVersion(value: IDnaHouseStyleEntity['keyVersion']) {
    this.setProperty('keyVersion', value);
  }

  get isActive(): IDnaHouseStyleEntity['isActive'] {
    return this._isActive;
  }

  set isActive(value: IDnaHouseStyleEntity['isActive']) {
    this.setProperty('isActive', value);
  }

  public activate(): void {
    this.setProperty('isActive', true);
  }

  public deactivate(): void {
    this.setProperty('isActive', false);
  }

  public override validate(): void {
    super.validate();
    if (!this._name || this._name.trim().length === 0) {
      throw new BusinessException('DnaHouseStyle name is required.');
    }
    if (this._scope === Enums.PipelinePolicyScope.DEPARTMENT) {
      if (!this._departmentId) throw new BusinessException('A DEPARTMENT-scope DnaHouseStyle requires a departmentId.');
    } else if (this._scope === Enums.PipelinePolicyScope.TENANT) {
      if (this._departmentId) throw new BusinessException('A TENANT-scope DnaHouseStyle must not carry a departmentId.');
    } else {
      throw new BusinessException('A DnaHouseStyle is owned by a DEPARTMENT or the TENANT, never a DOCTOR.');
    }
  }
}
