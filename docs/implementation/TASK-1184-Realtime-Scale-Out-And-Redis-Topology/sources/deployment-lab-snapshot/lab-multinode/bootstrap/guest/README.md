# bootstrap/guest — scripts and files that run inside lab guests

## Summary
- Guest-side prep and one-off setup for the lab VMs: identity reset and netplan, the NVIDIA stack on GPU nodes, the lab CA and seal Vault, generated secrets, Vault seeding, API keys, SYSTEM settings, registry disk, and E-11 test identities.
- All of them run as root inside a guest through `bootstrap/pve/gx.sh` (stdin) from pve-node1; their target VM is given per file below. Build order is `docs/lab-multinode.md` §3 (prep) and §10 (W7 steps 4-9).
- Secrets live only in `/root/lab-secrets/` on the guests; the scripts print key names, never values.

## Files
| file | purpose | inputs / args / env vars | runs on |
|---|---|---|---|
| `prep.sh` | Prep of a fresh clone of template 902 (link still down): hostname, machine-id, SSH host keys, replaces the template netplan with a static `10.10.1.<IP>/24`, disables swap, open-iscsi and multipath blacklist for Longhorn, formats/mounts the data disk at `/data` | `HN=<hostname> IP=<last octet> DATA=<yes\|no>` prepended on stdin; pushed to `/root/lab-prep.sh` and run by `pve/bootprep.sh` | each new VM (610-625, 630) |
| `vgtrim.sh` | Discards the unallocated space in the guest VG `ubuntu-vg` (`fstrim` covers only mounted filesystems); after a disk move | none; copy to `/root/lab-vgtrim.sh`, run `gx.sh <vmid> 90 < /root/lab-vgtrim.sh` | servers 610-612 |
| `registries.yaml` | k3s registry mirror: `registry.taphuynh.dev` -> `http://10.10.1.80:5000` (lab registry on lab-load, no credential; OD-W7-2 amended) | installed as `/etc/rancher/k3s/registries.yaml` by `pve/mirror-roll.sh` (stdin) | all 7 k3s nodes |
| `registry-disk.sh` | Moves the (empty) lab registry storage onto VM 630's 100 GB `medisk` disk (`virtio1`): blank-disk and empty-catalog checks, `mkfs.ext4 -E nodiscard`, fstab, restarts `lab-registry`. Revert steps in the header | none; prerequisite `qm set 630 --virtio1 medisk:100,iothread=1,discard=on` | lab-load (630) |
| `gpu-node.sh` | NVIDIA stack on a GPU VM (Secure Boot on: Canonical-signed 595.91.07 modules, `nouveau` blacklisted): `driver` (then reboot), `toolkit` (container toolkit 1.20.1), `verify` | `gpu-node.sh driver\|toolkit\|verify` | lab-gpu-1/2 (624/625) |
| `lab-ca.sh` | Lab-only internal CA: `init`, `leaf <name> <san-list>`, `sign <name> <san-list>` (CSR on stdin, cert to stdout), `cacert`. CA key stays in `/root/lab-secrets/ca` | subcommand + args as listed | lab-srv-1 (610) |
| `seal-vault.sh` | Stand-in Transit seal Vault 1.18.3 for the Profile M Vault (Shamir 1/1): `install`, `csr`, `cert` (signed cert + CA on stdin), `setup` (init, unseal, transit key, policy, token to `/root/lab-secrets/seal-token`), `unseal` (after a reboot) | subcommand | lab-load (630) |
| `lab-secrets.sh` | Namespace `hope-v2` and generated Secrets: `values` (generate `/root/lab-secrets/values.env` once), `apply`, `apply-m` (Profile M extras; needs the seal token), `registry` (not used: no registry credential) | subcommand | lab-srv-1 (610) |
| `lab-vault-seed.sh` | Seeds the lab Vault platform KV from `PLATFORM_SECRET_SETTINGS` of the deployed api image (values on stdin only, names + status printed); `gatewaykey <file>` writes `API_GATEWAY_KEY` | none, or `gatewaykey <file>`; reads `values.env` | lab-srv-1 (610) |
| `lab-gateway-key.sh` | Mints `API_GATEWAY_KEY` (SERVICE_ACCOUNT, scope `internal:stt:worker`, SYSTEM tenant) as the lab bootstrap super admin via `POST /api/v1/admin/api-keys`; into `hope-secrets` and Vault KV; restarts STT | none; reads `values.env`; port-forward 18868 | lab-srv-1 (610) |
| `lab-loadgen-key.sh` | Load driver credential: SDK ApiKey on the ArcaAI tenant with `stt:transcription:write/read`, written to `/root/lab-secrets/loadgen.env` (relay to lab-load with `pve/relay.sh`) | none; port-forward 18869 | lab-srv-1 (610) |
| `lab-settings.sh` | SYSTEM-tier settings an overlay cannot express (via `PUT /api/v1/admin/settings/registry/:key`): `s` (durability `none`), `m` (`replica`), `set <key> <json-value>` | `lab-settings.sh s\|m\|set <key> <json>`; reads `values.env` | lab-srv-1 (610) |
| `lab-lmstudio-gpu.sh` | Sets the LM Studio serving profile (`gpuSplit` priority [0], no disabled GPUs) on the SYSTEM `AiModel` rows (`PATCH /api/v1/admin/ai-models/:id`), then restarts LM Studio (OD-W7-11a). Revert in the header | none; port-forward 18870 | lab-srv-1 (610) |
| `lab-e11-clinician.sh` | E-11 test identity: user `e11-lab-clinician` (DOCTOR, ArcaAI) and one `AI_DOCUMENTATION` consent grant for the synthetic patient `e11-lab-patient-001`; credentials to `/root/lab-secrets/e11-clinician.env` (relay to lab-load) | none; port-forward 18870; reads `values.env` | lab-srv-1 (610) |
| `lab-e11-clinician-remove.sh` | Undoes the E-11 identity: revokes the grant, disables and soft-deletes the user, checks login fails, deletes the credential file (also remove it on lab-load by hand) | none; reads `values.env`, `e11-clinician.env`; port-forward 18871 | lab-srv-1 (610) |

## How to run
In build order (`docs/lab-multinode.md`):
1. §3: `pve/bootprep.sh` runs `prep.sh` per clone (copy `prep.sh` to `/root/lab-prep.sh` on pve-node1). After a datastore move: `vgtrim.sh` (§9).
2. §10 step 0 and 9: GPU VMs: `gpu-node.sh driver`, reboot, `gpu-node.sh toolkit`, verify `nvidia-smi`. Approval: the user in the L-LAB session ("until the end", OD-W7-9a).
3. §10 step 4: `lab-ca.sh init` on lab-srv-1; `seal-vault.sh install|csr|cert|setup` on lab-load (CSR signed with `lab-ca.sh sign`, the seal key never leaves lab-load); relay the seal token with `pve/relay.sh`.
4. §10 step 5, 5b: `lab-secrets.sh values`, `apply`, `apply-m`.
5. §10 step 5e: `registry-disk.sh` on lab-load; `registries.yaml` through `pve/mirror-roll.sh`.
6. §10 step 7: `lab-vault-seed.sh`, then (after the DB seed) `lab-gateway-key.sh`; `lab-settings.sh s|m|set`.
7. §10 step 8: `lab-loadgen-key.sh`, relayed to lab-load.
8. Later: `lab-lmstudio-gpu.sh` (LM Studio on GPU), `lab-e11-clinician.sh` before E-11 playback and `lab-e11-clinician-remove.sh` at its close-out (2026-11-26).

## Used by
- `docs/lab-multinode.md` §3, §9, §10; `pve/bootprep.sh` (`prep.sh`), `pve/mirror-roll.sh` (`registries.yaml`).
- Experiments: `w7/*` loadgens use `loadgen.env`; E-11 playback uses `e11-clinician.env`; `lab-settings.sh set` writes SYSTEM keys (e.g. `stt.streaming.maxConcurrent`, E-3 durability) as `docs/lab-multinode.md` §10.1 describes.
