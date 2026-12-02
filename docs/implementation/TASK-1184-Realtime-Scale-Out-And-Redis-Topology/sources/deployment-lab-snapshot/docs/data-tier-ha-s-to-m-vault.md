# Vault S → M: file storage → Raft (3 voters) → auto-unseal (TASK-1184 W6b)

## Summary

- **Path:** an **offline** `vault operator migrate` from `storage "file"` (PVC `hope-vault-data`) to Raft on pod 0's new volume. Pod 0 then starts alone and is seal-migrated from Shamir to Transit (on-prem) or AWS KMS (EKS). Voters 1 and 2 join through `retry_join` and auto-unseal.
- **Window: about 30 min** during which Vault answers nothing: Transit encrypt/decrypt of PHI fields fails closed, and AppRole logins fail. Pods already running keep their cached tokens.
- **Rollback:** the old PVC is only read, so S comes back exactly as it was at the start of the window.
- **Status:** render-checked; not run. The ordering below differs from the brief on purpose (§0).

## 0. Why the seal migration happens before voters 2 and 3 join

The brief's order was migrate → join voters 2 and 3 → seal-migrate. This runbook seal-migrates **while pod 0 is the only voter**, then lets 2 and 3 join already auto-unsealed:

- A Shamir-sealed node that joins must be unsealed by hand, with the shares, on every node.
- A seal migration on a multi-node cluster must step through the standbys before the active node (Vault seal docs).
- On one node, the seal migration is a single `unseal -migrate` sequence, and the joins need no human step.

The end state is the same. It has fewer manual unseals and no window where a cluster runs with mixed seals.

## 1. Facts this relies on

| Fact | Where |
|---|---|
| S: `storage "file"` at `/vault/data` on PVC `hope-vault-data`; Shamir 5/3; shares in Secret `hope-vault-unseal`, root token and bundle in `hope-vault-init`; the `vault-bootstrap` sidecar unseals and rotates AppRole secret_ids | `base/vault.yaml` |
| M: Raft at `/vault/data` on `data-hope-vault-{0,1,2}` (`local-strict`); `retry_join` to all three by `hope-vault-N.hope-vault-internal`; seal stanza in its own file `seal.hcl` (ConfigMap `hope-vault-seal`); the sidecar is gated so only pod 0 ever initialises or rotates | `components/data-tier-ha/vault.patch.yaml`, `vault-ha.yaml` |
| `vault operator migrate` is offline, needs an uninitialised destination, and supports file → raft | Vault docs, `operator migrate` |
| A seal change is applied by restarting with the new seal stanza and unsealing with `-migrate` and the OLD (Shamir) shares; those shares become the recovery keys | Vault docs, seal migration; `docs/vault-seal-migration.md` (this repo's history of the reverse move) |

## 2. Before the window

1. **The seal provider.**
   - *On-prem (Transit, OD-25):* a small dedicated **seal Vault** outside this cluster. It has its own Shamir unseal, operated by people, and its own backup. On it:
     ```bash
     vault secrets enable transit
     vault write -f transit/keys/hope-vault-autounseal
     vault policy write hope-autounseal - <<'EOF'
     path "transit/encrypt/hope-vault-autounseal" { capabilities = ["update"] }
     path "transit/decrypt/hope-vault-autounseal" { capabilities = ["update"] }
     EOF
     vault token create -orphan -period=24h -policy=hope-autounseal -field=token   # → Secret hope-vault-seal-transit/VAULT_TOKEN
     ```
     Set the real address in the environment's copy of `seal.hcl`: an overlay patch of ConfigMap `hope-vault-seal`, replacing `https://vault-seal.invalid:8200`. The seal Vault's leaf must chain to the ARCAAI Internal CA. **Losing the seal key loses this Vault**, because recovery keys cannot decrypt the root key: back the seal Vault up like a root CA.
   - *EKS:* a KMS key, the pods' IRSA / Pod Identity with `kms:Encrypt`, `kms:Decrypt` and `kms:DescribeKey`, and `seal.hcl` replaced by `seal "awskms" { region = "…" kms_key_id = "…" }`. No token Secret.
2. **Backups, off-cluster** (this is the rollback):
   ```bash
   NS=<ns>; umask 077
   kubectl -n $NS get secret hope-vault-init hope-vault-unseal hope-vault-approle hope-harness-vault-approle -o yaml > vault-secrets.yaml
   kubectl -n $NS exec hope-vault-0 -c vault -- tar czf - -C /vault data > vault-file-store.tgz
   sha256sum vault-*.{yaml,tgz} > SHA256SUMS      # move to the team secret store, delete local copies
   ```
3. **Commit A is in Git, and Argo auto-sync is paused** (plan doc §4).

## 3. Stop Vault (window starts)

```bash
kubectl -n $NS delete sts hope-vault --cascade=orphan      # the StatefulSet goes, the pod stays for a moment
kubectl -n $NS delete pod hope-vault-0                     # Vault is DOWN from here
kubectl -n $NS get pvc hope-vault-data                     # still Bound, untouched
```
`--cascade=orphan` is needed because `serviceName` and `volumeClaimTemplates` cannot be changed on the existing StatefulSet.

## 4. Migrate, start pod 0, seal-migrate

1. **Offline migration.** The source PVC is mounted read-only and **copied** into an `emptyDir` by an init container; `migrate` reads the copy. `vault operator migrate` writes a migration lock key into its *source* storage, so it fails on a read-only source ("error setting migration lock: … read-only file system", E-11 on the lab, 2026-11-26), and on a writable one a failed run would leave the lock in the S store, which the S Vault then refuses to start on.
   - **Retry after a failed run:** the target PVC `data-hope-vault-0` may already hold a raft store (the Job then refuses). Delete the Job and that PVC (it holds nothing but the failed attempt) before applying again.
   ```bash
   kubectl -n $NS apply -f deployment/k8s/out-of-band/vault-raft-migrate.yaml
   kubectl -n $NS logs -f job/hope-vault-raft-migrate     # ends with "vault-raft-migrate OK"
   kubectl -n $NS delete job hope-vault-raft-migrate       # frees the PVCs for the StatefulSet
   ```
   The Job also creates PVC `data-hope-vault-0` on the old node, so pod 0 lands where the data is.
2. **Sync.** `argocd app sync <app>` (or `--resource` for the Vault objects only, if you are doing one store at a time). It creates `hope-vault-internal`, the seal and gate ConfigMaps, the PDB and the new StatefulSet. Pod 0 adopts `data-hope-vault-0`. Pods 1 and 2 get new, empty PVCs and wait in `retry_join`.
3. **Pod 0 is in seal-migration mode:** the store is Shamir and the config says Transit/KMS.
   ```bash
   kubectl -n $NS exec hope-vault-0 -c vault -- vault status    # Initialized true, Sealed true, Seal Type shamir, Seal Migration in Progress: true
   ```
   The sidecar's plain unseal attempts fail in this mode, which is expected log noise. Unseal **with `-migrate`**, using three of the S-era shares:
   ```bash
   for k in key1 key2 key3; do
     kubectl -n $NS get secret hope-vault-unseal -o jsonpath="{.data.$k}" | base64 -d \
       | kubectl -n $NS exec -i hope-vault-0 -c vault -- sh -c \
         'read -r K; printf "{\"key\":\"%s\",\"migrate\":true}" "$K" | VAULT_TOKEN= vault write -format=json sys/unseal -; unset K' \
       | grep -E '"(progress|sealed|migration)"'
   done
   kubectl -n $NS exec hope-vault-0 -c vault -- vault status    # Sealed false, Seal Type transit (or awskms), Recovery Seal Type shamir
   ```
   Measured on the lab (E-11, 2026-11-26): `vault operator unseal -migrate -` does **not** read stdin (it sends `-` as the key: "'key' must be a valid hex or base64 string"), and `vault write sys/unseal key=- migrate=true` sends `migrate` as a string (refused). The JSON body above is built by the shell's `printf` builtin inside the pod, so the share is never on any process's argv. Progress goes 1/3, 2/3, then `sealed: false`.
4. **Voters 2 and 3** join on their own. `retry_join` reaches the now-unsealed leader, and auto-unseal opens them:
   ```bash
   ROOT=$(kubectl -n $NS get secret hope-vault-init -o jsonpath='{.data.root_token}' | base64 -d)
   kubectl -n $NS exec hope-vault-0 -c vault -- env VAULT_TOKEN=$ROOT vault operator raft list-peers
   #   hope-vault-0 leader voter, hope-vault-1 follower voter, hope-vault-2 follower voter
   kubectl -n $NS exec hope-vault-0 -c vault -- env VAULT_TOKEN=$ROOT vault operator raft autopilot state | head -20
   ```
   If a follower stays `Initialized false`, read its log. Usual causes: DNS for `hope-vault-0.hope-vault-internal`, the NetworkPolicy on 8201, or a transit token it cannot use.
5. **The sidecar** on pod 0 sees an initialised, unsealed Vault, finds `hope-vault-approle` and `hope-harness-vault-approle` present, and resumes the rotation loop. Nothing is re-provisioned.

## 5. Verification (window ends when all pass)

```bash
kubectl -n $NS get pods -l app=hope-vault                     # 3/3, each 2/2 Ready
kubectl -n $NS get endpoints hope-vault                       # 3 IPs (standbys forward to the active node)
# Survives a restart with NO human step: the acceptance test.
kubectl -n $NS delete pod hope-vault-1 && kubectl -n $NS wait --for=condition=Ready pod/hope-vault-1 --timeout=300s
kubectl -n $NS logs hope-vault-1 -c vault-bootstrap | tail -3   # "joined ... idling"; never "auto-unseal init"
# Transit works for the app role, end to end (same check as docs/vault-seal-migration.md §9 step 7):
RID=$(kubectl -n $NS get secret hope-vault-approle -o jsonpath='{.data.VAULT_ROLE_ID}' | base64 -d)
SID=$(kubectl -n $NS get secret hope-vault-approle -o jsonpath='{.data.VAULT_SECRET_ID}' | base64 -d)
kubectl -n $NS exec hope-vault-0 -c vault -- sh -c "T=\$(VAULT_TOKEN= vault write -field=token auth/approle/login role_id=$RID secret_id=$SID); VAULT_TOKEN=\$T vault write -field=ciphertext transit/encrypt/hope-phi plaintext=Y2FuYXJ5"
# Platform: hope-api ready, a consultation opens, a PHI field decrypts.
```
Then resume Argo auto-sync (plan doc §4) when the other stores' steps allow.

## 6. After the window

- The S-era Shamir shares are now **recovery keys**. Move Secret `hope-vault-unseal` off-cluster and delete it: a recovery key on the same cluster is not a control. `hope-vault-init` holds the root token the rotation loop uses; revoking it is the existing open item in `docs/vault-seal-migration.md`.
- **Raft snapshots** replace "tar the PVC": `vault operator raft snapshot save` daily to the object store. That is not built yet; it is an open question in `components/data-tier-ha/README.md`.
- Keep PVC `hope-vault-data` until the owner closes the migration.

## 7. Rollback

| When | How | Data |
|---|---|---|
| Before §4.3 (`-migrate` unseal) | `kubectl delete sts hope-vault --cascade=orphan; kubectl delete pod -l app=hope-vault`; remove `data-tier-ha` from the overlay (or revert commit A) and sync. Base recreates the S StatefulSet on `hope-vault-data`, which was never written | Nothing lost |
| After §4.3 | Same as above. The S store is still Shamir and still intact; the shares in the off-cluster `vault-secrets.yaml` open it | Writes made on the Raft cluster since the window (KV edits, rotated secret_ids) are lost. Re-run the sidecar's rotation, or restart the consumers so they pick up the republished Secret |
| Seal provider lost while running M | Running nodes keep serving. A restarted node stays sealed until the seal Vault or KMS is back. **This is the auto-unseal trade-off (OD-25):** the seal Vault must be at least as available as a restart window | — |

## 8. Failover test (E-14)

```bash
ROOT=...   # as §4.4
leader() { kubectl -n $NS exec hope-vault-0 -c vault -- env VAULT_TOKEN=$ROOT vault operator raft list-peers | awk '/leader/{print $1}'; }
L=$(leader); kubectl -n $NS delete pod $L --grace-period=0 --force; time until [ "$(leader 2>/dev/null)" ] && [ "$(leader)" != "$L" ]; do sleep 1; done
# Node power-off: qm stop <vmid of the leader's node>; the same measurement. Then: an app AppRole login + transit encrypt in a loop, counting errors.
```
Pass (Q-6): a new leader within seconds; no manual unseal on any restart; clients see only retryable errors during the election. Agent-injector behaviour is not relevant here (HOPE uses no injector annotations).
