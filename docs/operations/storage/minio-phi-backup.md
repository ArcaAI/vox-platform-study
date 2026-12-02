# PHI object-store backup: requirements and status

Purpose: what must be backed up from HOPE's object store (MinIO / SILO), what must not, and the constraints any backup design has to meet.
Last verified: 2026-11-30 against hope-v2@dev-2.3 and the `hope-v2-deployment` manifests (`deployment/k8s/base/silo.yaml`, `postgres-backup.yaml`, `out-of-band/`); no live cluster was read.
See also: [`09-infrastructure-devops.md`](../../../.claude/rules/09-infrastructure-devops.md#object-store-image--minio-is-silo-the-pgstysilo-fork-task-1029-2026-10-01) · [deployment/README.md](../deployment/README.md)

## Status

**No automated backup of the clinical object store is defined in `hope-v2-deployment`.** The in-cluster object store (`hope-silo`, behind the Service `hope-minio`) has no backup job
manifest: the only backup workload in `deployment/k8s/base/` is `postgres-backup.yaml` (Postgres, with `pgbackrest-bootstrap` under `out-of-band/`). PVCs on the single dev node
share one local disk, so a disk loss takes the recordings, the database and the Vault data together. A design for a backup job, its destination and its restore drill is an open
owner decision. The 2026-08 audit and design for the retired LAN MinIO host (VM 402) was removed from this repo; it lives in git history and its requirements are restated below.

## What must be backed up

- **Irreplaceable (back up verbatim):** the per-consultation recording objects, `raw/complete.wav` (nothing regenerates it) and `processed/complete.wav` (re-derivable only with the
  same model and configuration versions, so treat as irreplaceable), and patient attachments (excluding regenerated `.thumb.webp`). Include every per-tenant recordings bucket
  and any shared fallback bucket the audio resolver can write to (tenant bucket resolution falls back to the global audio bucket on a resolution failure, so a fallback bucket is a
  live PHI write target). Buckets can outlive the `TenantBucket` row that named them, so enumerate buckets from the object store, not only from the database.
- **Keep interim `chunk_*.pcm` objects** unless a sampled equivalence check proves them redundant: for a session that crashed mid-stream they are the only copy.
- **Reproducible, so excluded:** registry and CI artifacts, the model weights bucket (`hope-models`, republishable), observability buckets (Loki and Tempo, quota-capped), and MLflow artifacts.
  Include `transcript.json` / `metadata.json` anyway: they make a restored archive self-describing and cost little.
- **The asymmetry to remember in an incident:** transcripts survive a total object-store loss (Postgres holds the authoritative ciphertext), audio does not.

## Constraints on any design

1. **Separate failure domain.** The backup must not sit on the same disk or host as the store, or as the Postgres backups it protects (`hope-backups` bucket).
2. **Encrypted, with key custody separate from the destination.** PHI is at rest in plaintext in the store today (no server-side encryption); a backup copy must be encrypted client-side
   with a key that does not live on the machine holding the ciphertext.
3. **Scoped credentials, never root.** The job gets a read-only identity on the source buckets and a write-only one on the destination; the platform's runtime credential must not be able to
   delete backups (see the policies in `hope-v2-deployment` → `deployment/minio/` and the `minio-policy-sync` job).
4. **Retention interacts with deletion.** Recording retention is a platform setting (`recordings.retentionDays`, [`RECORDINGS_RETENTION_DAYS_KEY`](../../../packages/applications/src/services/settings-registry/descriptors/recordings.descriptors.ts));
   the cleanup in [`recording-retention`](../../../packages/applications/src/services/consultation/recording-retention) deletes objects, so backup retention must be decided explicitly against it, not inherited.
5. **A restore drill before it counts.** Restore one object and one whole bucket into a scratch bucket and compare checksums; a backup never restored is a hope, not a backup.
6. **Versioning and object lock are not a substitute.** They protect against deletion, not against losing the disk, and object lock on PHI collides with retention and erasure duties.

## Related

- `hope-v2-deployment` → `docs/database-backup-restore.md` — the Postgres backup and restore procedure
- [telemetry-phi-guardrails.md](../telemetry-phi-guardrails.md) — what may never reach telemetry (relevant to which trace data counts as PHI)
