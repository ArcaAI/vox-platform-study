# MinIO (SILO): local buckets and `hope-models` IAM policies

This directory holds the IAM policy documents that the local-dev `minio-setup` bootstrap
(`../docker-compose.yml`) mounts at `/policies`. This file describes what that bootstrap
creates, and why `hope-models` and `mlflow` are set up the way they are.

Last verified: 2026-11-30 against hope-v2@9454ba2 and hope-v2-deployment@96ba0be.

**Image.** Every environment runs SILO, `pgsty/silo:RELEASE.2026-09-16T00-00-00Z`, pinned by
digest. SILO is the community fork of the archived upstream MinIO (TASK-1029). The server binary
is `/usr/bin/silo`, and the image entrypoint maps `server …` to it. The same image also supplies
`/usr/bin/mc` for the setup steps. Never reintroduce `minio/minio`, `minio/mc` or `pgsty/minio`.

**Cluster.** The cluster object store is the in-cluster StatefulSet `hope-silo`, reached through
the Service `hope-minio`. Its buckets, policies and identities are created by the deployment
repo's `deployment/k8s/out-of-band/minio-bootstrap.yaml`, which embeds copies of the two policy
files here. Keep both in step by hand. The weight layout, the publish procedure and the list of
published models are owned by that repo: `docs/model-bucket-and-serving.md` and
`out-of-band/hope-models-publish.yaml`.

## Layout

| Path | What |
|---|---|
| `policies/hope-models-reader.json` | `ListBucket`, `GetBucketLocation` on `hope-models`; `GetObject`, `GetObjectVersion` on its objects |
| `policies/hope-models-publisher.json` | Reader rights, plus `ListBucketMultipartUploads`, `ListBucketVersions`, `GetBucketObjectLockConfiguration`, `PutObject`, `AbortMultipartUpload`, `ListMultipartUploadParts`, `PutObjectRetention`, `GetObjectRetention` |

## What `minio-setup` creates (local dev)

`minio-setup` runs again on every `up` and is idempotent.

| Bucket | Purpose | Versioning | Object lock | Notes |
|---|---|---|---|---|
| `hope-models` | Served model weights | **on** | **on** (only possible at creation) | Warns if the bucket exists without a lock. Dev fix: `mc rb --force minio/hope-models`, then `up` again |
| `mlflow` | MLflow's proxied artifact store | **off, deliberately** | no | See below |
| `recordings` | Consultation audio | off | no | `mc policy set public` is a no-op on current `mc`, see M-6 |
| `generated-audio` | TTS output | off | no | same as above |
| `documents` | Generated clinical documents | off | no | |
| `backups` | Backups | off | no | |
| `harness-claim-check` | Temporal claim-check payloads | off | no | Without it, workflow dispatch fails silently |
| `hope-tenant-checkpoints` | Tenant checkpoint archives | off | no | The worker also creates it at boot |

The STT working buckets (`hope-audio`, `hope-audio-chunks`) are created at runtime by `apps/stt`,
not by this bootstrap.

It also creates two users, `hope-models-reader` and `hope-models-publisher`. Their secrets come
from `MINIO_MODELS_{READER,PUBLISHER}_{KEY,SECRET}`, with obvious dev placeholders as defaults.
Each user gets the matching policy.

## Why the policies look like this

- **Weight consumers never hold the root key or the `MINIO_ACCESS_KEY` pair.** That pair can
  read and write every bucket, including PHI audio.
- **Neither policy grants `s3:DeleteObject`, and the reader has no `PutObject`.** That is what
  actually keeps a published prefix from changing. Object lock protects the bytes of each
  version, but not their visibility: a delete marker still hides an object (M-4).
- **`hope-models` and `mlflow` have opposite requirements.** `hope-models` must be immutable,
  so a promoted `s3://` URI always means the same bytes, which is why versioning and lock are on.
  `mlflow` must not be versioned. `mlflow gc` is MLflow's only hard delete, so with versioning on
  it would only write a delete marker and an erasure would quietly become retention (TASK-822 F-4).
- **Weights live in `hope-models`, not in MLflow artifacts.** In proxied mode MLflow can only
  hand out HTTP URLs, and vLLM's `runai_streamer` needs a real `s3://` URI. MLflow records only
  the URI and a checksum.
- **The version prefix is content-addressed:** `<quant>-<first 12 hex of sha256(SHA256SUMS)>`,
  from `deriveModelVersion` in
  `packages/applications/src/services/ai-model/publish/model-version.util.ts`.

## Measured `mc` behaviours (2026-08-30, upstream MinIO/mc of the same code line)

| # | Behaviour |
|---|---|
| M-1 | On a locked bucket, `mc retention info --default` prints `Object locking is not enabled.` and **exits 0**. On an unlocked bucket it exits 1. Go by the exit code, which is what the bootstrap does |
| M-2 | `mc mb --ignore-existing --with-lock` on an existing unlocked bucket reports success and still adds no lock |
| M-3 | `mc ls` is filtered by policy: the reader and publisher see only `hope-models`. Do not add `s3:ListAllMyBuckets` |
| M-4 | Under object lock and GOVERNANCE retention, `mc rm` still succeeds by writing a delete marker. Only the missing `DeleteObject` permission prevents it |
| M-5 | MinIO accepts both policy files verbatim |
| M-6 | `mc policy set public` is deprecated and does nothing (it says to use `mc anonymous`). `recordings` and `generated-audio` are therefore not actually anonymous-readable |
| M-7 | When the publisher overwrites a key, a new version is created and the old bytes are kept. Anonymous access to `hope-models` is denied |

## Related

- [../README.md](../README.md): compose layout and the Vault bootstrap
- [../../README.md](../../README.md): bring-up, services, ports
