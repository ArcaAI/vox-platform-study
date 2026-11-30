# Deployment-side lab snapshot (TASK-1184)

A read-only copy, taken 2026-11-30, of the lab material that lives in the `arca/hope-v2-deployment` repo. It keeps every lab script, per-experiment README and deployment-side experiment doc in this ticket folder next to the results that cite them.

**The deployment repo stays the source of truth.** Edit the scripts there, not here. Snapshot taken at deployment `main` @ `7f29344`.

| Here | Source in hope-v2-deployment |
|---|---|
| `lab-multinode/` | `deployment/k8s/overlays/lab-multinode/` (overlay, Helm values, `w7/<experiment>/` scripts and READMEs, `PATH-MAP.md`) |
| `docs/lab-multinode.md` | `docs/lab-multinode.md` (lab runbook) |
| `docs/data-tier-ha-s-to-m*.md` | `docs/` (E-11 / E-14 profile S to M data-tier procedures) |
| `docs/temporal-rebuild-512-shards.md` | `docs/` (W0b) |
| `docs/inference-scaling*.md` | `docs/` (E-7 / E-18 inference scaling) |

Left out: `lab-multinode/bootstrap/guest/lab-secrets.sh`, the script that generates the lab Secrets with `openssl rand` on lab-srv-1. It holds no values, but its connection-string templates match the repo's `hope-db-url-password` gitleaks rule, so read it in the deployment repo. Also `w7/LAB-DRIFT.log`: this repo ignores `*.log`, and an image digest in it matches `generic-api-key`.

Secret scan on copy: no credential values. The probes read `HOPE_API_URL` and the API key from the environment, and Grafana uses `existingSecret`.
