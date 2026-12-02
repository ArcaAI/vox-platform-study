# Encryption posture — local dev, and where production lives

The local-dev encryption posture, and pointers to where the production material is.

Last verified: 2026-11-30 against hope-v2@9454ba2 and hope-v2-deployment@96ba0be.

Production hardening (TLS, the internal CA, Vault seal and bootstrap, Postgres backups) is
deployment work for the in-cluster platform and lives in `arca/hope-v2-deployment`. This file
used to index a TASK-369 plan for the external VM tier (Patroni VMs 500–502, Vault VMs
430–432, MinIO VM 402). That tier is retired (TASK-833, TASK-847), so the plan no longer
describes any environment.

## Local dev

| Layer | Posture | Where |
|---|---|---|
| Postgres at rest | No transparent encryption. Relies on host full-disk encryption (FileVault / LUKS) | `docker/docker-compose.yml`, `postgres-data` volume comment |
| Redis | AOF on, RDB off. The AOF lives only in the container filesystem | `docker/docker-compose.yml`, `redis` |
| MinIO SSE | Off. A dev single-key KMS (`MINIO_KMS_SECRET_KEY`) and `mc encrypt set` lines are present but commented out | `docker/docker-compose.yml`, `minio` / `minio-setup` |
| In transit | Plaintext over loopback (`sslmode` unset) | `.env.dev` / `.env.test` |
| Field-level PHI | Vault Transit (dev-mode Vault, `transit/`) | `docker/configs/vault/dev-init.sh` |

## Production (deployment repo)

| Topic | Where in `arca/hope-v2-deployment` |
|---|---|
| Internal CA and TLS between services | `docs/internal-ca.md`, `docs/exposure-and-access.md` |
| Vault (single in-cluster `hope-vault`, Shamir seal) | `deployment/k8s/base/vault.yaml`, `docs/vault-fresh-cluster-bootstrap.md`, `docs/vault-seal-migration.md` |
| Postgres backup and restore | `docs/database-backup-restore.md` |
| Seal and Vault alerts | `deployment/k8s/base/prometheus/platform.rules.yml` (`HopeVaultSealed`, `HopeVaultDown`) |

The Vault Transit keys used for application-layer encryption (`hope-phi`, `hope-globalsetting`,
and others) are listed in [docs/operations/vault/README.md](../docs/operations/vault/README.md) §1.
