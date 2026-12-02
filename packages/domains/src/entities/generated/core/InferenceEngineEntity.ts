/* eslint-disable unused-imports/no-unused-imports */
/* eslint-disable @typescript-eslint/no-unused-vars */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { BusinessException } from '@arcaai/exceptions';
import { BaseTenantEntity, IBaseTenantEntity } from '../../../common';
import { JsonValue } from '../../../interfaces';
import { AiModelFormat } from '../../../enums';

// TASK-1188 C-1 (P2-OD-1) — ONE SYSTEM configuration row per engine instance or endpoint the
// platform runs. Configuration, never content: `tenantId` is always SYSTEM and the row is never
// cloned. It OWNS exactly one SYSTEM self-hosted `AiProviderConnection` (`connectionId`, 1:1), so
// `AiModel.sourceConnectionId` keeps addressing the engine unchanged.
//
// `engineType`, `mode` and `status` are TEXT governed by constants in @arcaai/applications; the
// vocabulary, the platform-admin gate and the health hysteresis live there. This entity carries
// structural invariants only.
export interface IInferenceEngineEntity extends IBaseTenantEntity {
  /** Identity, `^[a-z0-9][a-z0-9-]{1,62}$`, immutable after create. */
  slug: string;
  name?: string | null;
  engineType: string;
  servedTasks: string[];
  acceptedFormats: AiModelFormat[];
  mode: string;
  /** `{ path, expectStatus }` only — never a credential. */
  healthProbe?: JsonValue | null;
  status: string;
  statusChangedAt?: Date | null;
  /** `{ errorClass, httpStatus, consecutiveFailures }` only — never a message, URL or body. */
  statusDetail?: JsonValue | null;
  connectionId: string;
}

export class InferenceEngineEntity extends BaseTenantEntity {
  /** Same shape as a connection slug: a URL segment and an identity. */
  public static readonly SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{1,62}$/;

  private _slug: IInferenceEngineEntity['slug'];
  private _name?: IInferenceEngineEntity['name'];
  private _engineType: IInferenceEngineEntity['engineType'];
  private _servedTasks: IInferenceEngineEntity['servedTasks'];
  private _acceptedFormats: IInferenceEngineEntity['acceptedFormats'];
  private _mode: IInferenceEngineEntity['mode'];
  private _healthProbe?: IInferenceEngineEntity['healthProbe'];
  private _status: IInferenceEngineEntity['status'];
  private _statusChangedAt?: IInferenceEngineEntity['statusChangedAt'];
  private _statusDetail?: IInferenceEngineEntity['statusDetail'];
  private _connectionId: IInferenceEngineEntity['connectionId'];

  constructor(init: IInferenceEngineEntity) {
    super(init);
    this._slug = init.slug;
    this._name = init.name;
    this._engineType = init.engineType;
    this._servedTasks = init.servedTasks;
    this._acceptedFormats = init.acceptedFormats;
    this._mode = init.mode;
    this._healthProbe = init.healthProbe;
    this._status = init.status;
    this._statusChangedAt = init.statusChangedAt;
    this._statusDetail = init.statusDetail;
    this._connectionId = init.connectionId;
  }

  get slug(): IInferenceEngineEntity['slug'] {
    return this._slug;
  }

  set slug(value: IInferenceEngineEntity['slug']) {
    this.setProperty('slug', value);
  }

  get name(): IInferenceEngineEntity['name'] {
    return this._name;
  }

  set name(value: IInferenceEngineEntity['name']) {
    this.setProperty('name', value);
  }

  get engineType(): IInferenceEngineEntity['engineType'] {
    return this._engineType;
  }

  set engineType(value: IInferenceEngineEntity['engineType']) {
    this.setProperty('engineType', value);
  }

  get servedTasks(): IInferenceEngineEntity['servedTasks'] {
    return this._servedTasks;
  }

  set servedTasks(value: IInferenceEngineEntity['servedTasks']) {
    this.setProperty('servedTasks', value);
  }

  get acceptedFormats(): IInferenceEngineEntity['acceptedFormats'] {
    return this._acceptedFormats;
  }

  set acceptedFormats(value: IInferenceEngineEntity['acceptedFormats']) {
    this.setProperty('acceptedFormats', value);
  }

  get mode(): IInferenceEngineEntity['mode'] {
    return this._mode;
  }

  set mode(value: IInferenceEngineEntity['mode']) {
    this.setProperty('mode', value);
  }

  get healthProbe(): IInferenceEngineEntity['healthProbe'] {
    return this._healthProbe;
  }

  set healthProbe(value: IInferenceEngineEntity['healthProbe']) {
    this.setProperty('healthProbe', value);
  }

  get status(): IInferenceEngineEntity['status'] {
    return this._status;
  }

  set status(value: IInferenceEngineEntity['status']) {
    this.setProperty('status', value);
  }

  get statusChangedAt(): IInferenceEngineEntity['statusChangedAt'] {
    return this._statusChangedAt;
  }

  set statusChangedAt(value: IInferenceEngineEntity['statusChangedAt']) {
    this.setProperty('statusChangedAt', value);
  }

  get statusDetail(): IInferenceEngineEntity['statusDetail'] {
    return this._statusDetail;
  }

  set statusDetail(value: IInferenceEngineEntity['statusDetail']) {
    this.setProperty('statusDetail', value);
  }

  get connectionId(): IInferenceEngineEntity['connectionId'] {
    return this._connectionId;
  }

  set connectionId(value: IInferenceEngineEntity['connectionId']) {
    this.setProperty('connectionId', value);
  }

  public override validate(): void {
    super.validate();
    if (!InferenceEngineEntity.SLUG_PATTERN.test(this._slug ?? '')) {
      throw new BusinessException('Engine slug must be 2-63 lowercase letters, digits or hyphens, starting with a letter or digit');
    }
    if (!this._engineType || this._engineType.trim().length === 0) {
      throw new BusinessException('Engine type is required');
    }
    if (!this._mode || this._mode.trim().length === 0) {
      throw new BusinessException('Engine mode is required');
    }
    if (!this._connectionId || this._connectionId.trim().length === 0) {
      throw new BusinessException('An engine must own a provider connection');
    }
  }
}
