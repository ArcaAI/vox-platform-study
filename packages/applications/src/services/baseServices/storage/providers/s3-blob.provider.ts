import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateBucketCommand,
  CreateMultipartUploadCommand,
  DeleteBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListBucketsCommand,
  ListObjectsV2Command,
  PutBucketLifecycleConfigurationCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { NodeHttpHandler } from '@smithy/node-http-handler';
import { Agent as HttpsAgent } from 'node:https';
import { Readable } from 'stream';

import { StorageProvider } from '@arcaai/types';
import {
  BlobObjectHead,
  BlobObjectLocation,
  CompleteMultipartUploadParams,
  DeleteObjectParams,
  GetObjectParams,
  GetObjectRangeParams,
  IBlobStorageProvider,
  isStreamPutObjectParams,
  LifecycleRule,
  ListObjectsParams,
  ListObjectsResult,
  MultipartUploadParams,
  PresignGetParams,
  PresignedPutIntent,
  PresignPutIntentParams,
  PresignPutParams,
  PresignUploadPartParams,
  PutObjectParams,
  PutObjectStreamParams,
} from './IBlobStorageProvider';

/** S3's floor for every part but the last. */
const MIN_PART_BYTES = 5 * 1024 * 1024;
const DEFAULT_STREAM_PART_BYTES = 16 * 1024 * 1024;
const MAX_PARTS = 10_000;

/**
 * A host only the cluster can resolve: a bare service name, or a cluster-internal
 * suffix. `localhost` and IP literals stay signable, because a browser on the
 * same machine or network can reach them.
 */
function isClusterOnlyEndpoint(endpoint: string | undefined): boolean {
  if (!endpoint) return false;
  let hostname: string;
  try {
    hostname = new URL(endpoint).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (hostname === 'localhost' || hostname.startsWith('[')) return false;
  return !hostname.includes('.') || /\.(svc|cluster\.local|internal)$/.test(hostname);
}

/**
 * Construction config for {@link S3BlobProvider}. Non-secret values come from
 * AppSettings, credentials from SecretsService — resolved by the factory.
 */
export interface S3BlobProviderConfig {
  /** S3 endpoint URL. Omit for real AWS S3; set for MinIO/custom endpoints. */
  endpoint?: string;
  /**
   * Origin presigned URLs are SIGNED for (`TenantStorageConfig.publicEndpoint`,
   * set by a platform admin). SigV4 signs the `host`, so a URL signed for the
   * in-cluster endpoint cannot be rewritten afterwards — it has to be signed
   * for the address the browser will use. Omitted ⇒ sign with `endpoint`, or
   * refuse to sign when only the cluster can reach `endpoint`.
   */
  publicEndpoint?: string;
  region?: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Required for MinIO; defaults to true (matches the existing S3Service). */
  forcePathStyle?: boolean;
  /** Reported via {@link IBlobStorageProvider.provider}; defaults to MINIO. */
  provider?: StorageProvider;
  /**
   * Verify the endpoint's TLS certificate. Omitted ⇒ verify (the SDK default);
   * an explicit `false` is the deliberate relaxation described on the client
   * construction below. The env-tier default lives in `minioCertCheckFromEnv`
   * (`MINIO_CERT_CHECK`) and is applied by the caller, not here — this class
   * takes an answer, it does not read configuration.
   */
  certCheck?: boolean;
}

/**
 * S3-compatible blob provider. Backs both AWS S3 and MinIO via endpoint +
 * `forcePathStyle`. Presigning uses `@aws-sdk/s3-request-presigner`;
 * pagination uses `ListObjectsV2Command` + `ContinuationToken`.
 */
export class S3BlobProvider implements IBlobStorageProvider {
  readonly provider: StorageProvider;
  private readonly logger = new Logger(S3BlobProvider.name);
  private readonly client: S3Client;
  /** Signs presigned URLs only; never sends a request. Same as `client` when no public origin is set. */
  private readonly presignClient: S3Client;
  private readonly presignRefused: boolean;

  constructor(config: S3BlobProviderConfig) {
    this.provider = config.provider ?? StorageProvider.MINIO;
    this.presignRefused = !config.publicEndpoint && isClusterOnlyEndpoint(config.endpoint);
    const shared = {
      region: config.region ?? 'us-east-1',
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
      forcePathStyle: config.forcePathStyle ?? true,
    };
    this.client = new S3Client({
      ...shared,
      ...(config.endpoint ? { endpoint: config.endpoint } : {}),
      // ⚠️ DELIBERATE, REVERSIBLE SECURITY RELAXATION (owner ruling 2026-08-30,
      // `MINIO_CERT_CHECK`): MinIO keeps TLS but its certificate is not
      // verified, because the platform has no private CA to chain it to and
      // authenticates with a service-account key pair instead. Taken while PHI
      // hardening is de-prioritised — grep `MINIO_CERT_CHECK` to find every
      // site that has to be reverted when a CA lands.
      ...(config.certCheck === false ? { requestHandler: new NodeHttpHandler({ httpsAgent: new HttpsAgent({ rejectUnauthorized: false }) }) } : {}),
    });
    // Presigning is offline, so this client never opens a connection and
    // needs no TLS relaxation.
    this.presignClient = config.publicEndpoint ? new S3Client({ ...shared, endpoint: config.publicEndpoint }) : this.client;
  }

  /**
   * Every presigned URL goes to a client outside the cluster, so one signed for a
   * cluster-only host is a dead link. Refuse by name and say who can fix it: the
   * origin is per-instance configuration a platform admin sets, never a default.
   */
  private assertPresignable(): void {
    if (!this.presignRefused) return;
    throw new ServiceUnavailableException({
      code: 'STORAGE_PUBLIC_ENDPOINT_NOT_CONFIGURED',
      message: 'File links are unavailable: a platform admin must set the public download endpoint under Tenant storage → Configs.',
    });
  }

  /**
   * Runs a bucket-scoped S3 call, translating S3's `NoSuchBucket` into a
   * `NotFoundException` so it leaves the gateway as a 404 instead of an
   * unmapped 500. A bucket row can legitimately outlive — or precede — its
   * physical bucket (a seeded `TenantBucket` whose MinIO bucket was never
   * provisioned is the case that motivated this), and "the bucket isn't there"
   * is a not-found answer, not a server fault.
   *
   * Every other driver error propagates untouched: a connection failure or a
   * permission denial must NOT be reported to the caller as "not found".
   * `bucketExists` deliberately keeps using the raw client — it answers a
   * boolean and inspects the error itself.
   */
  private async forBucket<T>(bucket: string, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if ((error as { name?: string })?.name === 'NoSuchBucket') {
        throw new NotFoundException(`Bucket '${bucket}' does not exist`);
      }
      throw error;
    }
  }

  async putObject(params: PutObjectParams): Promise<void> {
    await this.forBucket(params.bucket, () =>
      this.client.send(
        new PutObjectCommand({
          Bucket: params.bucket,
          Key: params.key,
          Body: params.body,
          // A stream has no length of its own; S3 needs one to send it as a single PutObject
          // without buffering it first.
          ...(isStreamPutObjectParams(params) ? { ContentLength: params.contentLength } : {}),
          ContentType: params.contentType,
          Metadata: params.metadata,
        }),
      ),
    );
  }

  async getObject(params: GetObjectParams): Promise<Buffer> {
    const response = await this.forBucket(params.bucket, () => this.client.send(new GetObjectCommand({ Bucket: params.bucket, Key: params.key })));
    if (!response.Body) {
      throw new Error(`Object not found: ${params.bucket}/${params.key}`);
    }
    return this.streamToBuffer(response.Body as unknown as NodeJS.ReadableStream);
  }

  async getObjectStream(params: GetObjectParams): Promise<Readable> {
    const response = await this.forBucket(params.bucket, () => this.client.send(new GetObjectCommand({ Bucket: params.bucket, Key: params.key })));
    if (!response.Body) {
      throw new Error(`Object not found: ${params.bucket}/${params.key}`);
    }
    return response.Body as unknown as Readable;
  }

  async deleteObject(params: DeleteObjectParams): Promise<void> {
    await this.forBucket(params.bucket, () => this.client.send(new DeleteObjectCommand({ Bucket: params.bucket, Key: params.key })));
  }

  async listObjects(params: ListObjectsParams): Promise<ListObjectsResult> {
    const response = await this.forBucket(params.bucket, () =>
      this.client.send(
        new ListObjectsV2Command({
          Bucket: params.bucket,
          Prefix: params.prefix,
          ContinuationToken: params.continuationToken,
          MaxKeys: params.maxKeys,
        }),
      ),
    );

    const objects = (response.Contents ?? []).map((item) => ({
      key: item.Key ?? '',
      size: item.Size ?? 0,
      etag: item.ETag,
      lastModified: item.LastModified,
    }));

    return {
      objects,
      nextContinuationToken: response.NextContinuationToken,
      isTruncated: response.IsTruncated ?? false,
    };
  }

  async presignGet(params: PresignGetParams): Promise<string> {
    this.assertPresignable();
    // `private, no-store`: a presigned object is a bearer link to tenant data,
    // and on the public origin it crosses a CDN — an edge copy must never
    // outlive the signature (the store sends this header back on the object).
    return getSignedUrl(
      this.presignClient,
      new GetObjectCommand({
        Bucket: params.bucket,
        Key: params.key,
        ResponseCacheControl: 'private, no-store',
        ...(params.responseContentDisposition ? { ResponseContentDisposition: params.responseContentDisposition } : {}),
      }),
      {
        expiresIn: params.expiresInSeconds,
      },
    );
  }

  async presignPut(params: PresignPutParams): Promise<string> {
    this.assertPresignable();
    return getSignedUrl(this.presignClient, new PutObjectCommand({ Bucket: params.bucket, Key: params.key, ContentType: params.contentType }), {
      expiresIn: params.expiresInSeconds,
    });
  }

  /**
   * Content type and length are added to the signed headers (the presigner signs only `host`
   * otherwise), so the store rejects a body that differs. The checksum stays a real header rather
   * than being hoisted into the query, and no SSE header is sent — the bucket default applies.
   */
  async presignPutIntent(params: PresignPutIntentParams): Promise<PresignedPutIntent> {
    this.assertPresignable();
    const url = await getSignedUrl(
      this.presignClient,
      new PutObjectCommand({
        Bucket: params.bucket,
        Key: params.key,
        ContentType: params.contentType,
        ContentLength: params.contentLength,
        ...(params.checksumSha256 ? { ChecksumSHA256: params.checksumSha256 } : {}),
      }),
      {
        expiresIn: params.expiresSeconds,
        signableHeaders: new Set(['content-type', 'content-length']),
        unhoistableHeaders: new Set(['x-amz-checksum-sha256']),
      },
    );
    return {
      url,
      headers: {
        'Content-Type': params.contentType,
        'Content-Length': String(params.contentLength),
        ...(params.checksumSha256 ? { 'x-amz-checksum-sha256': params.checksumSha256 } : {}),
      },
    };
  }

  async headObject(params: BlobObjectLocation): Promise<BlobObjectHead | null> {
    try {
      const head = await this.forBucket(params.bucket, () =>
        this.client.send(new HeadObjectCommand({ Bucket: params.bucket, Key: params.key, ChecksumMode: 'ENABLED' })),
      );
      return {
        sizeBytes: head.ContentLength ?? 0,
        contentType: head.ContentType ?? 'application/octet-stream',
        etag: (head.ETag ?? '').replace(/"/g, ''),
        ...(head.ChecksumSHA256 ? { checksumSha256: head.ChecksumSHA256 } : {}),
      };
    } catch (error) {
      const e = error as { name?: string; $metadata?: { httpStatusCode?: number } };
      if (e?.name === 'NotFound' || e?.name === 'NoSuchKey' || e?.$metadata?.httpStatusCode === 404) return null;
      throw error;
    }
  }

  async getObjectRange(params: GetObjectRangeParams): Promise<Buffer> {
    const response = await this.forBucket(params.bucket, () =>
      this.client.send(new GetObjectCommand({ Bucket: params.bucket, Key: params.key, Range: `bytes=${params.start}-${params.end}` })),
    );
    if (!response.Body) throw new Error(`Object not found: ${params.bucket}/${params.key}`);
    return this.streamToBuffer(response.Body as unknown as NodeJS.ReadableStream);
  }

  async createBucket(bucket: string): Promise<void> {
    await this.client.send(new CreateBucketCommand({ Bucket: bucket }));
  }

  async deleteBucket(bucket: string): Promise<void> {
    await this.forBucket(bucket, () => this.client.send(new DeleteBucketCommand({ Bucket: bucket })));
  }

  async bucketExists(bucket: string): Promise<boolean> {
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: bucket }));
      return true;
    } catch (error) {
      const status = (error as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
      const name = (error as { name?: string })?.name;
      if (status === 404 || name === 'NotFound' || name === 'NoSuchBucket') {
        return false;
      }
      throw error;
    }
  }

  async setLifecycle(bucket: string, rules: LifecycleRule[]): Promise<void> {
    await this.forBucket(bucket, () =>
      this.client.send(
        new PutBucketLifecycleConfigurationCommand({
          Bucket: bucket,
          LifecycleConfiguration: {
            Rules: rules.map((rule) => ({
              ID: rule.id,
              Filter: { Prefix: rule.prefix ?? '' },
              Status: rule.enabled ? 'Enabled' : 'Disabled',
              ...(rule.expirationDays !== undefined ? { Expiration: { Days: rule.expirationDays } } : {}),
            })),
          },
        }),
      ),
    );
  }

  async healthCheck(): Promise<boolean> {
    try {
      await this.client.send(new ListBucketsCommand({}));
      return true;
    } catch (error) {
      this.logger.warn({
        message: 'S3 blob storage health check failed',
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  /**
   * Streams a body of unknown length: one PutObject when it fits in a single part, otherwise a
   * multipart upload with parts of exactly `partSizeBytes` (the last may be shorter). Memory is
   * bounded by one part. Any failure — source, S3 or abort — aborts the multipart upload so no
   * orphaned parts hold storage.
   */
  async putObjectStream(params: PutObjectStreamParams): Promise<{ sizeBytes: number }> {
    const partSize = Math.max(MIN_PART_BYTES, params.partSizeBytes ?? DEFAULT_STREAM_PART_BYTES);
    const { signal } = params;
    const sendOpts = signal ? { abortSignal: signal } : undefined;
    let uploadId: string | undefined;
    const parts: Array<{ PartNumber: number; ETag: string }> = [];
    let pending: Buffer[] = [];
    let pendingBytes = 0;
    let total = 0;

    const uploadPart = async (body: Buffer) => {
      if (!uploadId) {
        const created = await this.forBucket(params.bucket, () =>
          this.client.send(new CreateMultipartUploadCommand({ Bucket: params.bucket, Key: params.key, ContentType: params.contentType }), sendOpts),
        );
        uploadId = String(created?.UploadId ?? '');
        if (!uploadId) throw new Error(`CreateMultipartUpload returned no UploadId for '${params.key}'`);
      }
      const partNumber = parts.length + 1;
      if (partNumber > MAX_PARTS) throw new Error(`object '${params.key}' exceeds ${MAX_PARTS} parts`);
      const res = await this.client.send(
        new UploadPartCommand({
          Bucket: params.bucket,
          Key: params.key,
          UploadId: uploadId,
          PartNumber: partNumber,
          Body: body,
          ContentLength: body.length,
        }),
        sendOpts,
      );
      parts.push({ PartNumber: partNumber, ETag: String(res?.ETag ?? '') });
    };

    try {
      for await (const c of params.body) {
        signal?.throwIfAborted();
        const chunk = Buffer.isBuffer(c) ? c : Buffer.from(c as Uint8Array);
        if (chunk.length === 0) continue;
        pending.push(chunk);
        pendingBytes += chunk.length;
        total += chunk.length;
        while (pendingBytes > partSize) {
          const all = Buffer.concat(pending, pendingBytes);
          pending = [all.subarray(partSize)];
          pendingBytes = all.length - partSize;
          await uploadPart(all.subarray(0, partSize));
        }
      }
      signal?.throwIfAborted();
      const rest = Buffer.concat(pending, pendingBytes);
      pending = [];
      if (!uploadId) {
        await this.forBucket(params.bucket, () =>
          this.client.send(
            new PutObjectCommand({ Bucket: params.bucket, Key: params.key, Body: rest, ContentLength: rest.length, ContentType: params.contentType }),
            sendOpts,
          ),
        );
        return { sizeBytes: total };
      }
      if (rest.length > 0) await uploadPart(rest);
      await this.client.send(
        new CompleteMultipartUploadCommand({ Bucket: params.bucket, Key: params.key, UploadId: uploadId, MultipartUpload: { Parts: parts } }),
        sendOpts,
      );
      return { sizeBytes: total };
    } catch (error) {
      if (uploadId) {
        await this.client
          .send(new AbortMultipartUploadCommand({ Bucket: params.bucket, Key: params.key, UploadId: uploadId }))
          .catch(() => undefined);
      }
      params.body.destroy();
      throw error;
    }
  }

  async createMultipartUpload(params: BlobObjectLocation & { contentType?: string }): Promise<{ uploadId: string }> {
    const created = await this.forBucket(params.bucket, () =>
      this.client.send(new CreateMultipartUploadCommand({ Bucket: params.bucket, Key: params.key, ContentType: params.contentType })),
    );
    const uploadId = String(created?.UploadId ?? '');
    if (!uploadId) throw new Error(`CreateMultipartUpload returned no UploadId for '${params.key}'`);
    return { uploadId };
  }

  /** Signed with `presignClient`, so the URL names the public endpoint the browser can reach. */
  async presignUploadPart(params: PresignUploadPartParams): Promise<string> {
    this.assertPresignable();
    return getSignedUrl(
      this.presignClient,
      new UploadPartCommand({
        Bucket: params.bucket,
        Key: params.key,
        UploadId: params.uploadId,
        PartNumber: params.partNumber,
        ...(params.contentLength !== undefined ? { ContentLength: params.contentLength } : {}),
      }),
      { expiresIn: params.expiresInSeconds },
    );
  }

  async completeMultipartUpload(params: CompleteMultipartUploadParams): Promise<{ sizeBytes: number }> {
    await this.forBucket(params.bucket, () =>
      this.client.send(
        new CompleteMultipartUploadCommand({
          Bucket: params.bucket,
          Key: params.key,
          UploadId: params.uploadId,
          MultipartUpload: { Parts: params.parts.map((p) => ({ PartNumber: p.partNumber, ETag: p.etag })) },
        }),
      ),
    );
    const head = await this.client.send(new HeadObjectCommand({ Bucket: params.bucket, Key: params.key }));
    return { sizeBytes: Number(head?.ContentLength ?? 0) };
  }

  async abortMultipartUpload(params: MultipartUploadParams): Promise<void> {
    try {
      await this.client.send(new AbortMultipartUploadCommand({ Bucket: params.bucket, Key: params.key, UploadId: params.uploadId }));
    } catch (error) {
      // Idempotent: an upload that is already gone (aborted, completed, swept) is not an error.
      if ((error as { name?: string })?.name === 'NoSuchUpload') return;
      throw error;
    }
  }

  private streamToBuffer(stream: NodeJS.ReadableStream): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      stream.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
      stream.on('end', () => resolve(Buffer.concat(chunks)));
      stream.on('error', reject);
    });
  }
}
