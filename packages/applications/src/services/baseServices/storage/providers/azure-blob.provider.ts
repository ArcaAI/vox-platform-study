import { BlobSASPermissions, BlobServiceClient, generateBlobSASQueryParameters, SASProtocol, StorageSharedKeyCredential } from '@azure/storage-blob';
import { Logger, NotFoundException } from '@nestjs/common';
import { Readable } from 'stream';

import { StorageProvider } from '@arcaai/types';
import {
  BlobObjectHead,
  BlobObjectLocation,
  DeleteObjectParams,
  GetObjectParams,
  GetObjectRangeParams,
  IBlobStorageProvider,
  isStreamPutObjectParams,
  LifecycleRule,
  ListObjectsParams,
  ListObjectsResult,
  PresignGetParams,
  PresignedPutIntent,
  PresignPutIntentParams,
  PresignPutParams,
  PutObjectParams,
  StorageNotSupportedError,
} from './IBlobStorageProvider';

/** Block size and parallelism for a streamed `putObject` — bounds its memory to 8 MiB. */
const STREAM_BLOCK_BYTES = 4 * 1024 * 1024;
const STREAM_MAX_CONCURRENCY = 2;

/**
 * Construction config for {@link AzureBlobProvider}. Either a full
 * `connectionString` (preferred — carries the account key for SAS) or an
 * `accountName` + `accountKey` pair must be supplied. Resolved by the factory:
 * `accountName` from AppSettings, secrets from SecretsService.
 */
export interface AzureBlobProviderConfig {
  /** Storage account name (used to build the blob endpoint URL). */
  accountName: string;
  /** Account shared key. Required for SAS presigning when no connection string. */
  accountKey?: string;
  /** Full connection string (alternative to accountName + accountKey). */
  connectionString?: string;
  /** Endpoint suffix; defaults to `core.windows.net` (Azure public cloud). */
  endpointSuffix?: string;
}

/**
 * Azure Storage Blob provider. Maps the abstraction's "bucket" → Azure
 * container. Presigning uses SAS (`generateBlobSASQueryParameters`);
 * pagination uses `listBlobsFlat().byPage({ continuationToken, maxPageSize })`.
 *
 * Note: blob lifecycle management (ILM) is an account-level management-plane
 * operation absent from the `@azure/storage-blob` data SDK, so
 * {@link AzureBlobProvider.setLifecycle} throws {@link StorageNotSupportedError}.
 */
export class AzureBlobProvider implements IBlobStorageProvider {
  readonly provider = StorageProvider.AZURE_BLOB;
  private readonly logger = new Logger(AzureBlobProvider.name);
  private readonly client: BlobServiceClient;
  /** Present only when an account key is known; required for SAS presigning. */
  private readonly sharedKeyCredential?: StorageSharedKeyCredential;

  constructor(config: AzureBlobProviderConfig) {
    const suffix = config.endpointSuffix ?? 'core.windows.net';
    let accountName = config.accountName;
    let accountKey = config.accountKey;

    if (config.connectionString) {
      const parsed = AzureBlobProvider.parseConnectionString(config.connectionString);
      accountName = accountName || parsed.accountName || '';
      accountKey = accountKey ?? parsed.accountKey;
      this.client = BlobServiceClient.fromConnectionString(config.connectionString);
      // Reconstruct a shared key credential so SAS presigning still works.
      if (accountName && accountKey) {
        this.sharedKeyCredential = new StorageSharedKeyCredential(accountName, accountKey);
      }
    } else if (accountKey) {
      this.sharedKeyCredential = new StorageSharedKeyCredential(accountName, accountKey);
      this.client = new BlobServiceClient(`https://${accountName}.blob.${suffix}`, this.sharedKeyCredential);
    } else {
      throw new Error('AzureBlobProvider requires either a connectionString or accountName + accountKey');
    }
  }

  /**
   * Runs a container-scoped call, translating Azure's `ContainerNotFound` into
   * a `NotFoundException` so it leaves the gateway as a 404 instead of an
   * unmapped 500 — the Azure counterpart of the S3 provider's `NoSuchBucket`
   * mapping. A container row can legitimately outlive, or precede, the physical
   * container; "the container isn't there" is a not-found answer, not a server
   * fault.
   *
   * The condition arrives on `RestError.code` (and is mirrored on
   * `details.errorCode`), NOT on `name` as it is in the AWS SDK — so this reads
   * both. Every other SDK error propagates untouched: an authentication or
   * throttling failure must NOT be reported to the caller as "not found".
   * `bucketExists` needs no wrapping — `exists()` already answers a boolean.
   */
  private async forContainer<T>(bucket: string, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      const code = (error as { code?: string })?.code ?? (error as { details?: { errorCode?: string } })?.details?.errorCode;
      if (code === 'ContainerNotFound') {
        throw new NotFoundException(`Container '${bucket}' does not exist`);
      }
      throw error;
    }
  }

  async putObject(params: PutObjectParams): Promise<void> {
    const blockBlobClient = this.client.getContainerClient(params.bucket).getBlockBlobClient(params.key);
    const options = {
      ...(params.contentType ? { blobHTTPHeaders: { blobContentType: params.contentType } } : {}),
      metadata: params.metadata,
    };
    if (isStreamPutObjectParams(params)) {
      // Staged block upload: at most STREAM_BLOCK_BYTES × STREAM_MAX_CONCURRENCY in memory,
      // whatever the object size (the SDK defaults are 8 MiB × 5).
      await this.forContainer(params.bucket, () => blockBlobClient.uploadStream(params.body, STREAM_BLOCK_BYTES, STREAM_MAX_CONCURRENCY, options));
      return;
    }
    await this.forContainer(params.bucket, () => blockBlobClient.uploadData(params.body, options));
  }

  async getObject(params: GetObjectParams): Promise<Buffer> {
    const blockBlobClient = this.client.getContainerClient(params.bucket).getBlockBlobClient(params.key);
    return this.forContainer(params.bucket, () => blockBlobClient.downloadToBuffer());
  }

  async getObjectStream(params: GetObjectParams): Promise<Readable> {
    const blockBlobClient = this.client.getContainerClient(params.bucket).getBlockBlobClient(params.key);
    const response = await this.forContainer(params.bucket, () => blockBlobClient.download());
    if (!response.readableStreamBody) {
      throw new Error(`Object has no readable stream body: ${params.bucket}/${params.key}`);
    }
    return response.readableStreamBody as Readable;
  }

  async deleteObject(params: DeleteObjectParams): Promise<void> {
    await this.forContainer(params.bucket, () => this.client.getContainerClient(params.bucket).getBlockBlobClient(params.key).deleteIfExists());
  }

  async listObjects(params: ListObjectsParams): Promise<ListObjectsResult> {
    const iterator = this.client
      .getContainerClient(params.bucket)
      .listBlobsFlat({ prefix: params.prefix })
      .byPage({ continuationToken: params.continuationToken, maxPageSize: params.maxKeys });

    const { value } = await this.forContainer(params.bucket, () => iterator.next());
    const blobItems = value?.segment?.blobItems ?? [];

    const objects = blobItems.map((item) => ({
      key: item.name,
      size: item.properties?.contentLength ?? 0,
      etag: item.properties?.etag,
      lastModified: item.properties?.lastModified,
    }));

    const nextContinuationToken = value?.continuationToken || undefined;

    return {
      objects,
      nextContinuationToken,
      isTruncated: Boolean(nextContinuationToken),
    };
  }

  async presignGet(params: PresignGetParams): Promise<string> {
    const sas = this.buildSas(params.bucket, params.key, BlobSASPermissions.parse('r'), params.expiresInSeconds);
    const blobClient = this.client.getContainerClient(params.bucket).getBlockBlobClient(params.key);
    return `${blobClient.url}?${sas}`;
  }

  async presignPut(params: PresignPutParams): Promise<string> {
    const sas = this.buildSas(params.bucket, params.key, BlobSASPermissions.parse('cw'), params.expiresInSeconds, params.contentType);
    const blobClient = this.client.getContainerClient(params.bucket).getBlockBlobClient(params.key);
    return `${blobClient.url}?${sas}`;
  }

  /**
   * SAS with the same TTL as S3. Azure has no request-checksum header, so `checksumSha256` is not
   * enforced at the store — callers must re-hash after upload. Content length is not signable in a
   * SAS either; the size is checked via {@link headObject} on completion.
   */
  async presignPutIntent(params: PresignPutIntentParams): Promise<PresignedPutIntent> {
    const sas = this.buildSas(params.bucket, params.key, BlobSASPermissions.parse('cw'), params.expiresSeconds, params.contentType);
    const blobClient = this.client.getContainerClient(params.bucket).getBlockBlobClient(params.key);
    return {
      url: `${blobClient.url}?${sas}`,
      headers: { 'x-ms-blob-type': 'BlockBlob', 'Content-Type': params.contentType, 'Content-Length': String(params.contentLength) },
    };
  }

  async headObject(params: BlobObjectLocation): Promise<BlobObjectHead | null> {
    const blob = this.client.getContainerClient(params.bucket).getBlockBlobClient(params.key);
    try {
      const props = await this.forContainer(params.bucket, () => blob.getProperties());
      return {
        sizeBytes: props.contentLength ?? 0,
        contentType: props.contentType ?? 'application/octet-stream',
        etag: (props.etag ?? '').replace(/"/g, ''),
      };
    } catch (error) {
      if ((error as { statusCode?: number })?.statusCode === 404) return null;
      throw error;
    }
  }

  async getObjectRange(params: GetObjectRangeParams): Promise<Buffer> {
    const blob = this.client.getContainerClient(params.bucket).getBlockBlobClient(params.key);
    return this.forContainer(params.bucket, () => blob.downloadToBuffer(params.start, params.end - params.start + 1));
  }

  async createBucket(bucket: string): Promise<void> {
    await this.client.getContainerClient(bucket).createIfNotExists();
  }

  async deleteBucket(bucket: string): Promise<void> {
    await this.client.getContainerClient(bucket).deleteIfExists();
  }

  async bucketExists(bucket: string): Promise<boolean> {
    return this.client.getContainerClient(bucket).exists();
  }

  /**
   * Not supported on the Azure data-plane SDK. Blob lifecycle (ILM) is an
   * account-level management-plane operation — configure it via Azure Resource
   * Manager (`azure-mgmt-storage`) or the portal.
   */
  setLifecycle(bucket: string, rules: LifecycleRule[]): Promise<void> {
    return Promise.reject(
      new StorageNotSupportedError(
        `Azure blob lifecycle management (ILM) is an account-level management-plane operation not available ` +
          `in the @azure/storage-blob data SDK (requested ${rules.length} rule(s) for container '${bucket}'). ` +
          `Configure it via Azure Resource Manager (azure-mgmt-storage) or the Azure portal.`,
      ),
    );
  }

  // Streaming put + browser multipart back tenant checkpoints, which live in the S3/MinIO platform
  // bucket only. Refused loudly rather than half-implemented.
  async putObjectStream(): Promise<{ sizeBytes: number }> {
    throw new Error('checkpoint multipart is S3-only');
  }

  async createMultipartUpload(): Promise<{ uploadId: string }> {
    throw new Error('checkpoint multipart is S3-only');
  }

  async presignUploadPart(): Promise<string> {
    throw new Error('checkpoint multipart is S3-only');
  }

  async completeMultipartUpload(): Promise<{ sizeBytes: number }> {
    throw new Error('checkpoint multipart is S3-only');
  }

  async abortMultipartUpload(): Promise<void> {
    throw new Error('checkpoint multipart is S3-only');
  }

  async healthCheck(): Promise<boolean> {
    try {
      await this.client.getProperties();
      return true;
    } catch (error) {
      this.logger.warn({
        message: 'Azure blob storage health check failed',
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  private buildSas(bucket: string, key: string, permissions: BlobSASPermissions, expiresInSeconds: number, contentType?: string): string {
    if (!this.sharedKeyCredential) {
      throw new Error(
        'Azure SAS presigning requires a shared key credential ' + '(provide an account key, or a connection string containing AccountKey).',
      );
    }
    const now = Date.now();
    return generateBlobSASQueryParameters(
      {
        containerName: bucket,
        blobName: key,
        permissions,
        startsOn: new Date(now),
        expiresOn: new Date(now + expiresInSeconds * 1000),
        protocol: SASProtocol.Https,
        ...(contentType ? { contentType } : {}),
      },
      this.sharedKeyCredential,
    ).toString();
  }

  private static parseConnectionString(connectionString: string): { accountName?: string; accountKey?: string } {
    const result: { accountName?: string; accountKey?: string } = {};
    for (const segment of connectionString.split(';')) {
      const idx = segment.indexOf('=');
      if (idx === -1) continue;
      const key = segment.slice(0, idx).trim();
      const value = segment.slice(idx + 1).trim();
      if (key === 'AccountName') result.accountName = value;
      else if (key === 'AccountKey') result.accountKey = value;
    }
    return result;
  }
}
