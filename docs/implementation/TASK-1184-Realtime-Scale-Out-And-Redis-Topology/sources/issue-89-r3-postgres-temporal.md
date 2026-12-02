# Issue 89 R3: Postgres HA (Q-4) and Temporal HA (Q-8)

Date: 2026-11-20. Read-only research. Tag UNVERIFIED = not confirmed from a primary source.
Repo facts via `gh api` on 2026-11-20 (licence, archived flag, latest release).
CNPG docs were read as markdown from the repo: https://github.com/cloudnative-pg/cloudnative-pg/tree/main/docs/src
(the docs website fetch returned empty; the repo files are the same source). Abbreviation: docs/src/X.md = that path.

## Q-4 Postgres HA

### 4.1 Operator comparison (as of 2026-11-20)

| | CloudNativePG | Zalando postgres-operator | Crunchy PGO | Percona PG operator |
|---|---|---|---|---|
| Licence | Apache-2.0 | MIT | Apache-2.0 code; images from Crunchy Developer Portal under Developer Program terms | GitHub shows NOASSERTION (UNVERIFIED which licence; check LICENSE) |
| Latest release | v1.30.2 (2026-11-17) | v2.0.3 (2026-10-02) | v6.0.4 / v5.8.10 (2026-11-16) | v3.1.0 (2026-09-09) |
| Archived | no | no | no | no |
| PG 18 | Yes: 1.30.x supports PG 15-18 | Release notes list "Support for Postgres 18 (#3035)"; v2.0.3 default image is still spilo-17 (so 18 is opt-in, UNVERIFIED how mature) | UNVERIFIED | Yes implied: v3.1.0 notes say pg_tde works "with PostgreSQL 17 and 18" |
| Maturity | CNCF Incubating (README) | Zalando-internal origin, Patroni+Spilo | Crunchy-backed; trademark/branding terms | Percona-backed, smaller community (391 stars vs 9.6k CNPG) |
| Failover | Native instance manager + operator, Kubernetes API as source of truth, NO Patroni | Patroni (in Spilo image) | Patroni | Patroni (UNVERIFIED in primary doc; derived from PGO fork) |
| Backup | Barman Cloud Plugin (S3/MinIO) + PITR; in-tree barmanObjectStore removed from 1.32 | WAL-G/WAL-E via Spilo; logical backup job | pgBackRest | pgBackRest |
| Built-in pooler | `Pooler` CRD = PgBouncer | PgBouncer (v2.0.3 changed default auth to scram-sha-256, md5 now needs manifest change) | PgBouncer | PgBouncer (UNVERIFIED) |
| Monitoring | Prometheus exporter built in, pooler metrics `cnpg_pgbouncer_*` | exporter sidecar (UNVERIFIED) | pgMonitor stack | PMM (UNVERIFIED) |

Sources: CNPG https://github.com/cloudnative-pg/cloudnative-pg (README: "Cloud Native Computing Foundation Incubating project");
supported releases https://github.com/cloudnative-pg/cloudnative-pg/blob/main/docs/src/supported_releases.md (row 1.30.x: Kubernetes 1.34-1.36, PG 15-18, EOL ~Mar 2027);
Zalando https://github.com/zalando/postgres-operator/releases (v2.0.3 body; older release body: "Support for Postgres 18 (#3035)" and an earlier note that PG18 was not yet in Spilo);
Crunchy https://github.com/CrunchyData/postgres-operator (README "License and Terms": Apache 2.0 source, Developer Portal image terms);
Percona https://github.com/percona/percona-postgresql-operator/releases/tag/v3.1.0.
CNPG policy: a minor release roughly every 2-3 months, each supported until 3 months after the next minor (supported_releases.md). That is a fast cadence the platform must follow.

Notes:
- CNPG release 1.30.x is "supported", 1.29 EOL 2026-09-29. Plan operator upgrades roughly twice a year at minimum.
- Crunchy's Postgres images come under the Crunchy Developer Program terms; check acceptability for an air-gapped hospital (UNVERIFIED terms detail).

### 4.2 RPO 0: synchronous replication and loss of the sync standby (CNPG)

Source: https://github.com/cloudnative-pg/cloudnative-pg/blob/main/docs/src/replication.md ("Data Durability and Synchronous Replication") and failover.md ("Failover Quorum").

- Config: `spec.postgresql.synchronous: {method: any, number: 1, dataDurability: required}` on `instances: 3`. `method: any` = quorum-based (`ANY 1 (...)`). Doc says `dataDurability` defaults to `required`.
- `required`, quote: "write operations will pause if the required number of synchronous standbys is unavailable. This ensures zero data loss (RPO=0) but may reduce database availability during network disruptions or standby failures." With 2 of 3 lost: "no write operations will be allowed until at least one of the standbys is available again."
- `preferred` ("self-healing mode"): "write operations will continue even if fewer than the requested number of standbys are available." Warning, quote: "This mode may result in data loss if all standbys become unavailable." Only healthy replicas are put in `synchronous_standby_names`.
- Failover quorum (`synchronous.failoverQuorum: true`): the operator promotes a replica only if it can confirm the replica holds all synchronously committed data; otherwise it does NOT fail over (chooses durability over availability). Without it, even with sync replication, a primary plus aligned standby lost together can lead to promoting a lagging replica (doc example).
- Implication for RPO about 0: use `required` + `failoverQuorum: true`. With `instances: 3, number: 1` a single node loss keeps writes flowing (the other standby covers). With `instances: 2` (one standby) any standby loss halts writes. Recommend 3 instances for M. In profile S (1 instance) RPO is bounded only by backup/WAL archive (RPO about seconds to minutes), not 0. Must be stated in the product doc.
- Latency cost: each commit waits for a standby fsync/ack; cross-node LAN adds roughly 1 RTT per commit (general Postgres behaviour, no figure in primary source).

### 4.3 Storage: local vs Longhorn

Source: https://github.com/cloudnative-pg/cloudnative-pg/blob/main/docs/src/storage.md
- Quote: "Local storage enables shared-nothing architectures, which is more suitable for high transactional and very large database (VLDB) workloads, as it guarantees higher and more predictable performance."
- Section "Block storage considerations (Ceph/Longhorn)", quote: "defining additional replicas at the storage level can lead to write amplification, unnecessarily increasing disk I/O and space usage." and "consider reducing the number of replicas at the block storage level to one, while ensuring that no single point of failure (SPoF) exists at the storage level for the entire `Cluster` resource."
- Longhorn mitigation in the doc: strict-local data locality in a custom StorageClass, plus pod anti-affinity so each instance's volume sits on a different node; a lost host is handled by `cnpg destroy` and re-clone from the primary.
- Consequence for OD-18 (Longhorn with 2 replicas): CNPG's guidance is a Postgres-specific StorageClass with `numberOfReplicas: 1` + `dataLocality: strict-local` (UNVERIFIED exact Longhorn parameter names; doc links https://longhorn.io/docs/1.7.0/high-availability/data-locality/). Keep the 2-replica class for MinIO/other non-self-replicating data. 3 CNPG instances x 2 Longhorn replicas = 6 copies and write amplification.
- Also noted: a 3-node cluster with strict-local means a node loss takes its instance; CNPG rebuilds elsewhere only if another node has capacity and anti-affinity allows.
- k3s `local-path` PVC is node-bound (fits CNPG); it has no replication, so in S the only copy is on one disk.

### 4.4 Prisma behind PgBouncer

Sources: https://www.prisma.io/docs/orm/v7/prisma-client/setup-and-configuration/databases-connections/pgbouncer ; search summary of the Prisma 7 upgrade guide https://www.prisma.io/docs/guides/upgrade-prisma-orm/v7 (directUrl in datasource block is deprecated in v7; direct URL for CLI goes in `prisma.config.ts`; not re-read in full, treat as PARTLY VERIFIED).
- Quote: "For Prisma Client to work reliably, PgBouncer must run in Transaction mode."
- Prepared statements: "Prisma uses prepared statements"; set PgBouncer `max_prepared_statements` > 0 (PgBouncer 1.21+ supports protocol-level prepared statements in transaction mode).
- `pgbouncer=true` in the URL: doc says not to set it on PgBouncer 1.21.0 or later.
- Migrations: Schema Engine uses a single connection; point CLI at a direct connection via `prisma.config.ts` (the doc uses a `DIRECT_URL` env var). The existing "migrations use a direct URL" design stays valid.
- Driver adapter: runtime client built with `@prisma/adapter-pg` on the pooled URL; `pg` adapter default has no connect timeout (set `connectionTimeoutMillis`; Prisma search summary).
- CNPG specifics (https://github.com/cloudnative-pg/cloudnative-pg/blob/main/docs/src/connection_pooling.md):
  - `Pooler` default is 3 PgBouncer pods, `session` pool mode, 1000 client conns each, default pool size 10 per user/database pair. Prisma needs `spec.pgbouncer.poolMode: transaction` and `parameters.max_prepared_statements` set explicitly (`max_prepared_statements` is in the allowed-parameters list).
  - Pooler targets a service: type `rw` goes to `<cluster>-rw` (follows the primary on failover); `ro` to `<cluster>-ro`.
  - Pooler needs the PgBouncer image 1.19+; docs example pins ghcr.io/cloudnative-pg/pgbouncer:1.25.1. Upstream PgBouncer latest is 1.26.1 (2026-10-14).
  - Migrations: bypass the pooler, use `<cluster>-rw:5432` directly (`directUrl`/`DIRECT_URL`). Advisory locks (used by Prisma migrate) do not work through transaction pooling, so this is required.
  - Session features (LISTEN/NOTIFY, session advisory locks, `SET` per session) break in transaction mode; Temporal's SQL driver and any LISTEN user must connect directly or via a separate session-mode Pooler (inference, not stated in the doc).
- Pooler pods are a Deployment, so they survive primary failover; clients see a brief connection reset and reconnect.

### 4.5 Connection budget (N replicas)

No single doc formula; arithmetic derived from the docs:
- Server side: `max_connections` budget must cover: PgBouncer server connections = (pooler pods) x (default_pool_size x active user/db pairs) + direct clients (Temporal, migrations, admin) + CNPG reserved (`superuser_reserved_connections`, replication slots/walsenders, exporter) + headroom.
- Example for current 200: 3 pooler pods x 10 x 2 pairs (app + hope) = 60 server conns, + Temporal direct 2 services x pool 20 = 40, + reserved/admin 20 = about 120 of 200. Scale: adding PgBouncer pods multiplies server conns; use `max_db_connections` / `max_user_connections` (allowed pooler parameters) to cap total irrespective of pod count.
- Replica count N (read replicas) does not change write-side budget; each standby has its own `max_connections` that must be >= primary's (Postgres requirement, hot standby).
- Client side: 12 workloads x N pods x Prisma pool size are multiplexed by PgBouncer `max_client_conn` (1000 per pooler pod default).

### 4.6 Migrating plain StatefulSet to CNPG

Source: https://github.com/cloudnative-pg/cloudnative-pg/blob/main/docs/src/database_import.md ; bootstrap.md ; logical_replication.md.
- `bootstrap.initdb.import` (`type: microservice` or `monolith`): uses `pg_dump -Fd` + `pg_restore` over the network. Doc: "stop write operations on the source before the final import ... hence why this feature is referred to as 'offline import'". Downtime = dump+restore time (grows with data size). Imports one DB (microservice) or several DBs + roles (monolith).
- Minimal-downtime option: import schema-only (`import.schemaOnly`) then a `Subscription` resource for continuous logical replication, then cut over (database_import.md says this "can also be leveraged for performing major PostgreSQL upgrades with minimal downtime"; see logical_replication.md for limits: sequences, DDL and large objects are not replicated, UNVERIFIED details - check doc before use; needs `wal_level=logical` on the source = restart of the old StatefulSet).
- `bootstrap.pg_basebackup`: physical clone of a live cluster of the SAME major version via streaming replication; source must be "binary-compatible"; combined with `replica.enabled`/replica cluster you get a continuously streaming copy then promote = seconds of downtime. Requires a replication role and pg_hba on the source, and compatible image/glibc/collation and extensions (the old StatefulSet image vs a CNPG operand image may differ: UNVERIFIED for HOPE's image; a collation mismatch silently corrupts indexes). Best candidate if the source is PG 18 with common extensions.
- Cutover steps (generic): lower app traffic or enable maintenance window, stop writes, promote the replica cluster (`replica.enabled: false`), repoint `-rw` / pooler, verify, keep the old StatefulSet read-only for rollback.
- Prisma migration history lives in the DB (`_prisma_migrations`), so the physical clone or full import preserves it.

### 4.7 Profile S: CNPG `instances: 1` then `instances: 3`

- Supported pattern: `Cluster` with `instances: 1` runs a single primary with no standby; scaling `spec.instances` to 3 makes the operator clone replicas from the primary (pg_basebackup via streaming; docs/src/architecture.md "Synchronizing the state"). No data migration or new CR needed, so S->M is a patch of `instances` (+ `synchronous` stanza, + Longhorn StorageClass swap, which does NOT change in place; PVC storage class of the existing instance cannot be edited, so new replicas can use a new class but the first instance keeps its PVC: plan a switchover then re-create the old instance, UNVERIFIED in primary doc).
- Single-instance costs: operator + CRDs + webhook cert dependency in S (extra control plane footprint, small); a cluster-level `-rw` Service and Pooler come for free; PITR via Barman Cloud Plugin to MinIO works with 1 instance (WAL archive is the only RPO protection in S).
- Single-instance caveat: a rolling update (minor/config change needing restart) restarts the only instance = downtime; with `instances: 1` there is no switchover target. Also node drain blocks unless `enablePDB` is adjusted (UNVERIFIED in this read; see docs/src/kubernetes_upgrade.md).
- Verdict: yes, a reasonable default; benefits are uniform CR, backup path and metrics across S/M/EKS/hospital.

## Q-8 Temporal HA

Repo state: temporalio/temporal v1.32.2 (2026-11-02, MIT); temporalio/helm-charts chart `temporal-1.8.0` (2026-11-03, MIT, not archived).

### 8.1 Services, replicas, shard count
- Four services: frontend, history, matching, worker (https://docs.temporal.io/temporal-service/temporal-server). Upgrade guide says "Run at least two instances of each service" (https://docs.temporal.io/self-hosted-guide/upgrade-server). So M: 2 replicas each minimum; S: 1 each (no HA).
- History shards: production checklist, quote: "You set Shard capacity, and often overall Temporal Service throughput, at build time and can't adjust it later." (https://docs.temporal.io/self-hosted-guide/production-checklist). Raising it needs a new cluster and namespace migration. Temporal blog states 512 for small production clusters and rarely beyond 4096 (https://web.temporal.io/blog/scaling-temporal-the-basics, 2023, via search summary). The helm-charts README example uses `numHistoryShards: 512`.
- Implication: pick one value (512 is the common choice) for ALL profiles (S, M, EKS, hospital) before first install, because S->M migration cannot change it. A shard count that is too small caps throughput; a bigger one costs more DB rows/contention on a tiny Postgres (UNVERIFIED cost).
- `numHistoryShards` must be identical across all history pods and kept unchanged during upgrades (upgrade page).

### 8.2 Persistence and visibility
- Default store: PostgreSQL 12+ supported (helm values example `postgres12` / `postgres12_pgx`); visibility on SQL is supported since server 1.20, and standard visibility is removed (1.24); Elasticsearch/OpenSearch optional (https://docs.temporal.io/visibility ). Supported PG versions listed as "v12 or later" for visibility; PG 18 for Temporal is UNVERIFIED but implied by "12 or later".
- Recommendation basis: SQL visibility is enough for a small platform; ES adds a 3-node stateful system (not worth under HA scope). Use separate DBs `temporal` and `temporal_visibility` (same cluster is fine).
- Direct connection (not via transaction-mode PgBouncer) is the safer path; Temporal's pgx driver uses prepared statements (UNVERIFIED; no doc found stating PgBouncer support). Budget Temporal connection pools directly (see 4.5).
- Do NOT share Temporal's DB with Prisma app data in one logical DB; a separate CNPG `Cluster` for Temporal gives independent failover/backup but doubles instance footprint; a second DB in the same Cluster is lighter (trade-off below).

### 8.3 Rolling upgrades and Postgres failover
- Upgrade (https://docs.temporal.io/self-hosted-guide/upgrade-server): schema first (`temporal-sql-tool`), then binaries one service at a time (common order: frontend, worker, matching, history). No skipping minor versions (patches may be skipped). "running Workflow Executions continue. Expect brief, retryable latency while History instances restart and Shards move." Newer binary on older schema fails to start (helm README: also unsupported).
- Postgres failover (CNPG): UNVERIFIED from a Temporal primary doc. Reasoned behaviour: history shards retry persistence ops; during the promotion window (seconds, plus up to 40-55 s node-loss detection in CNPG failover.md for node failure) workflow tasks stall and fail with retryable errors, then resume; no workflow state is lost if RPO 0 (sync). With `preferred` durability or async, committed history events could be lost on failover and Temporal may hit shard ownership/consistency errors (UNVERIFIED). Test by chaos: kill primary under load.
- CNPG node-failure timing: operator sees the primary unready about 40 to 55 s after node unreachable with default kube-controller-manager settings (failover.md); clean switchover is much faster (lease durations 15 s default in the failover doc; exact switchover seconds UNVERIFIED).

### 8.4 helm-charts status for production
Source: https://github.com/temporalio/helm-charts README (raw) , release temporal-1.8.0 (2026-11-03).
- Chart deploys Temporal server only; BYO database, no DB sub-charts. Tested release pipeline; Helm repo is the preferred install method.
- Production-relevant knobs: `existingSecret`/`secretKey` for DB credentials; `useHelmHooks: false` for Flux/Rancher/Terraform; ArgoCD cannot tell install from upgrade and ignores Helm hooks if native hooks exist (matters since the platform uses Argo CD: schema job ordering must be handled); `server.config.persistence.numHistoryShards`; `passwordCommand` from server 1.31+.
- Warnings: `helm uninstall` may remove all data depending on config; upgrade schema before `helm upgrade`; dynamic config change triggers rolling restart of all pods.
- No official statement "production-ready" or HA guide in the README (UNVERIFIED beyond that). Chart pre-1.0 history was unstable; now at 1.8.0.

### 8.5 Worker scaling and KEDA
- KEDA has a Temporal scaler, since KEDA v2.17 (community-maintained): https://keda.sh/docs/2.19/scalers/temporal/ . Metadata: `endpoint`, `taskQueue`, `namespace`, `targetQueueSize` (default 5), `activationTargetQueueSize` (default 0), `queueTypes` (workflow/activity), worker-versioning options. Doc warns backlog-based activation may be unreliable for scale-to-zero. KEDA latest v2.21.1 (2026-11-15, Apache-2.0).
- Workers are your own Deployment (the batch-transcription worker); the Temporal "worker" service is internal and unrelated. Scale app workers on task-queue backlog; Temporal server services scale on CPU/persistence latency via HPA (UNVERIFIED target metrics).
- Scaler needs frontend reachability and task-queue backlog info (via DescribeTaskQueue); verify on the Temporal version in use.

## Recommendation candidates (trade-offs)

1. Operator: CNPG for all profiles. Pro: Apache-2.0, CNCF Incubating, PG 15-18, no Patroni, native quorum sync + failoverQuorum, Barman Cloud Plugin to MinIO, built-in Pooler. Con: fast minor cadence (3-month support tail), in-tree backup removed in 1.32 so Barman plugin is mandatory, plugin = extra component. Alternatives (Zalando/Crunchy/Percona) rely on Patroni with an etcd-less Kubernetes DCS: no clear win; Crunchy images carry Developer Portal terms; Zalando default image still PG 17.
2. Durability: M uses `instances: 3`, `method: any`, `number: 1`, `dataDurability: required`, `failoverQuorum: true` = RPO 0 at the cost of write stall when both standbys are lost. Alternative `preferred` = availability first, RPO not 0 (healthcare mismatch). Decision for owner: accept write stall vs data loss; I lean `required`.
3. Storage: Postgres on its own StorageClass (local-path or Longhorn 1 replica + strict-local) with anti-affinity, not the shared 2-replica Longhorn class (avoids 6 copies). Trade-off: loses Longhorn volume-level node-loss protection for PG, relying on streaming replicas instead; in M with only 3 nodes and 3 instances this is exactly one instance per node.
4. Pooling: CNPG `Pooler` (2-3 pods, `transaction`, `max_prepared_statements` > 0) for the 12 workloads via Prisma adapter; migrations and Temporal direct to `-rw`. Trade-off: session features unavailable via pooler; one more hop.
5. Migration: prefer `pg_basebackup` replica cluster + promote for minimal downtime if image/extensions are binary-compatible; fall back to `initdb.import` offline (downtime scales with data); logical replication for cross-major or incompatible images. Check collation/glibc first.
6. Profile S: CNPG `instances: 1` + Barman WAL archive to MinIO; S->M = scale to 3 and add `synchronous`. Accept: S has RPO > 0 and downtime on restarts.
7. Temporal: single shard decision now (512 suggested), 2 replicas per service in M, SQL visibility on the same HA Postgres (separate databases), helm chart `temporal-1.8.0` with `existingSecret` and `useHelmHooks` tuned for Argo CD, schema-before-binary upgrade runbook. Option: separate small CNPG `Cluster` for Temporal if isolation of failover/IO matters (costs 3 more instances).
8. Scaling: KEDA Temporal scaler for the batch-transcription workers (targetQueueSize tuned; avoid scale-to-zero on low traffic) vs plain HPA on CPU; scaler is community-maintained.
9. Open verification items before decision: Temporal behaviour under Postgres failover (chaos test), Longhorn strict-local parameters, CNPG import tool on the real image, Percona/Crunchy PG18, Temporal PgBouncer compatibility.
