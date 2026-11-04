/**
 * TASK-984 — presigned URLs are SIGNED for the public origin, not rewritten.
 *
 * Deliberately NOT mocking the AWS SDK: the defect is about what the real
 * signer puts in the URL. Presigning is offline, so no network is touched.
 *
 * `verifySigV4Query` is an independent re-implementation of the AWS SigV4
 * query-string check an S3 server (MinIO) performs: it recomputes the
 * signature from the URL's own host and path. A URL signed for
 * `hope-minio:9000` and edited to say `admin.example.com` fails it; a URL
 * signed for `admin.example.com` passes.
 */

import { createHash, createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StorageProvider } from '@arcaai/types';
import { S3BlobProvider, type S3BlobProviderConfig } from '../s3-blob.provider';

const SECRET = 'test-secret';

function makeProvider(overrides: Partial<S3BlobProviderConfig> = {}): S3BlobProvider {
  return new S3BlobProvider({
    endpoint: 'https://hope-minio:9000',
    region: 'us-east-1',
    accessKeyId: 'test-access',
    secretAccessKey: SECRET,
    forcePathStyle: true,
    provider: StorageProvider.MINIO,
    ...overrides,
  });
}

const hmac = (key: Buffer | string, data: string) => createHmac('sha256', key).update(data).digest();
const sha256 = (data: string) => createHash('sha256').update(data).digest('hex');

/** Recompute the SigV4 presigned-query signature for the URL as a server receives it. */
function verifySigV4Query(rawUrl: string, secretAccessKey: string): boolean {
  const url = new URL(rawUrl);
  const pairs = url.search.slice(1).split('&');
  const signature = pairs.find((pair) => pair.startsWith('X-Amz-Signature='))?.split('=')[1];
  const get = (name: string) => decodeURIComponent(pairs.find((pair) => pair.startsWith(`${name}=`))?.split('=')[1] ?? '');

  const canonicalQuery = pairs
    .filter((pair) => !pair.startsWith('X-Amz-Signature='))
    .sort((a, b) => (a.split('=')[0] < b.split('=')[0] ? -1 : 1))
    .join('&');
  const canonicalRequest = ['GET', url.pathname, canonicalQuery, `host:${url.host}`, '', 'host', 'UNSIGNED-PAYLOAD'].join('\n');

  const amzDate = get('X-Amz-Date');
  const [, date, region, service] = get('X-Amz-Credential').split('/');
  const scope = `${date}/${region}/${service}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonicalRequest)].join('\n');

  const signingKey = hmac(hmac(hmac(hmac(`AWS4${secretAccessKey}`, date), region), service), 'aws4_request');
  return createHmac('sha256', signingKey).update(stringToSign).digest('hex') === signature;
}

describe('S3BlobProvider presigning origin (TASK-984)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-17T10:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('signs a GET for the public origin when one is configured', async () => {
    const provider = makeProvider({ publicEndpoint: 'https://admin.example.com' });

    const url = new URL(await provider.presignGet({ bucket: 'hope-audio', key: '2026/09/a.wav', expiresInSeconds: 3600 }));

    expect(url.origin).toBe('https://admin.example.com');
    expect(url.pathname).toBe('/hope-audio/2026/09/a.wav');
    expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe('host');
    expect(verifySigV4Query(url.toString(), SECRET)).toBe(true);
  });

  it('a URL signed for another host does NOT verify once its host is rewritten', async () => {
    const signed = await makeProvider({ endpoint: 'https://store.example.net' }).presignGet({ bucket: 'hope-audio', key: 'a.wav', expiresInSeconds: 3600 });
    const rewritten = signed.replace('https://store.example.net', 'https://admin.example.com');

    expect(verifySigV4Query(signed, SECRET)).toBe(true);
    expect(verifySigV4Query(rewritten, SECRET)).toBe(false);
  });

  it.each(['https://store.example.net', 'http://localhost:9000', 'http://127.0.0.1:9000', 'http://[::1]:9000'])(
    'keeps signing with %s, which a client can reach, when no public origin is configured',
    async (endpoint) => {
      const url = new URL(await makeProvider({ endpoint }).presignGet({ bucket: 'b', key: 'k', expiresInSeconds: 60 }));

      expect(url.origin).toBe(endpoint);
    },
  );

  it('keeps signing for real AWS S3, which has no endpoint', async () => {
    const provider = makeProvider({ endpoint: undefined, forcePathStyle: false, provider: StorageProvider.AWS_S3 });

    expect(new URL(await provider.presignGet({ bucket: 'b', key: 'k', expiresInSeconds: 60 })).hostname).toContain('amazonaws.com');
  });

  describe('TASK-1148 — an endpoint only the cluster can reach, with no public origin', () => {
    const presigns: Array<[string, (provider: S3BlobProvider) => Promise<unknown>]> = [
      ['presignGet', (p) => p.presignGet({ bucket: 'b', key: 'k', expiresInSeconds: 60 })],
      ['presignPut', (p) => p.presignPut({ bucket: 'b', key: 'k', expiresInSeconds: 60, contentType: 'text/plain' })],
      ['presignPutIntent', (p) => p.presignPutIntent({ bucket: 'b', key: 'k', contentType: 'text/plain', contentLength: 1, expiresSeconds: 60 })],
      ['presignUploadPart', (p) => p.presignUploadPart({ bucket: 'b', key: 'k', uploadId: 'u', partNumber: 1, expiresInSeconds: 60 })],
    ];

    it.each(presigns)('%s refuses by name instead of returning a dead link', async (_name, presign) => {
      await expect(presign(makeProvider())).rejects.toMatchObject({
        status: 503,
        response: { code: 'STORAGE_PUBLIC_ENDPOINT_NOT_CONFIGURED' },
      });
    });

    it.each(['http://minio:9000', 'https://hope-minio.hope-v2-dev.svc:9000', 'https://hope-minio.hope-v2-dev.svc.cluster.local:9000', 'https://store.internal'])(
      'treats %s as cluster-only',
      async (endpoint) => {
        await expect(makeProvider({ endpoint }).presignGet({ bucket: 'b', key: 'k', expiresInSeconds: 60 })).rejects.toMatchObject({ status: 503 });
      },
    );

    it('signs once a public origin is set, whichever domain it names', async () => {
      const url = new URL(await makeProvider({ publicEndpoint: 'https://files.another-domain.example' }).presignGet({ bucket: 'b', key: 'k', expiresInSeconds: 60 }));

      expect(url.origin).toBe('https://files.another-domain.example');
      expect(verifySigV4Query(url.toString(), SECRET)).toBe(true);
    });
  });

  it('keeps a port on the public origin', async () => {
    const provider = makeProvider({ endpoint: 'http://localhost:9000', publicEndpoint: 'http://127.0.0.1:9000' });

    const url = new URL(await provider.presignGet({ bucket: 'b', key: 'k', expiresInSeconds: 60 }));

    expect(url.origin).toBe('http://127.0.0.1:9000');
    expect(verifySigV4Query(url.toString(), SECRET)).toBe(true);
  });

  it('asks the store to mark the download private, no-store so a CDN on the public origin never caches it', async () => {
    const url = new URL(await makeProvider({ publicEndpoint: 'https://admin.example.com' }).presignGet({ bucket: 'b', key: 'k', expiresInSeconds: 60 }));

    expect(url.searchParams.get('response-cache-control')).toBe('private, no-store');
  });

  it('signs a PUT for the public origin too', async () => {
    const provider = makeProvider({ publicEndpoint: 'https://admin.example.com' });

    const url = new URL(await provider.presignPut({ bucket: 'b', key: 'k', expiresInSeconds: 60, contentType: 'text/plain' }));

    expect(url.origin).toBe('https://admin.example.com');
  });
});
