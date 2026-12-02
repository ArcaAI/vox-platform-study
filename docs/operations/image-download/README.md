# Downloading CI-built images to a workstation (over the LAN, never Cloudflare)

Last verified: 2026-11-30 against hope-v2@dev-2.3 (script and service list; LAN addresses drift, re-check them as §1 says). See also: [run-images-locally](../run-images-locally/README.md) · [ci-cd-variables](../ci-cd-variables/README.md)

Operator runbook for pulling the images a GitLab pipeline built for a given commit and saving
them as `docker load`-able tarballs. Written from the 2026-10-26 run that fetched
`b2de077f`, `f2f39b66` and `5aeb64cc` (pipelines #1528, #1529, and the existing dev build).

**Hard rule: image layers never travel through the Cloudflare tunnel.** The tunnel is capped at
~2 MB/s (parallel streams make it worse), while the LAN relay below moves ~50 MB/s. Small
metadata calls (GitLab API, the registry's token endpoint `git.taphuynh.dev/jwt/auth`) do go
through Cloudflare and that is fine.

## 0. Quick reference

```bash
# 1. find what exists           (§2)
# 2. rebuild if it is gone      (§3)  — ALL-<semver> tag, SKIP_TESTS=true, cancel publish-sdk
# 3. open the LAN relay         (§4)
docker login 127.0.0.1:5055     # GitLab user + PAT with read_registry
scripts/fetch-images.sh -t sha-<sha8> --registry 127.0.0.1:5055 --gzip
# 4. clean up                   (§6)
```

## 1. How the pieces fit

| Thing | Value |
|---|---|
| Registry (LAN, plain HTTP — what CI pushes to) | `10.10.1.110:5050` (GitLab, VM 410) |
| Registry (tunnel, HTTPS — **do not pull through it**) | `registry.taphuynh.dev` |
| Image name | `<registry>/arca/hope-v2/<service>:<tag>` |
| Tags every build pushes | `sha-<sha8>` only; plus `ALL-x.y.z` on a release tag. Promotes push no tag. The registry keeps the 5 newest builds per image (TASK-1189) |
| Service list | `.github/services.json` (16 promotable services; `python-base` only with `--include-base`) |
| Download script | `scripts/fetch-images.sh` (`--help` for every flag) |

The workstation (Mac, `192.168.68.x`) **cannot reach `10.10.1.0/24` directly**, and cannot reach
`pve-node1` (`192.168.68.130`) at L3 either — adding a PVE firewall allow does not fix it, so do
not touch the firewall. The usable bridge is the **cloudflared LXC**, which is dual-homed:

| LXC | Workstation-side IP | Lab-side IP |
|---|---|---|
| 101 `cloudflared` | `192.168.68.108` (DHCP; `.113` in 2026-10, `.119` before; seen `.108` 2026-11-21) | `10.10.1.2` |
| 102 `cloudflared-rb` | `192.168.68.111` | `10.10.1.2` |

IPs drift — re-check with `pct exec 101 -- ip -4 -o addr` before relying on them.

## 2. Check whether the images still exist

1. Find the pipeline(s) for the commit (GitLab MCP `list_pipelines` with `sha`, or the UI).
   A green `dev-*` pipeline means the images were built — **not** that they still exist.
2. Ask the registry, through the relay once it is open (§4):

   ```bash
   for s in admin-console api database gpu-process-exporter guardrail harness harness-worker \
            lmstudio nlp nlp-gpu qdrant-init stt-ml-runtime stt-worker text tts vllm; do
     docker manifest inspect --insecure "127.0.0.1:5055/arca/hope-v2/${s}:sha-<sha8>" \
       >/dev/null 2>&1 && echo "OK   $s" || echo "MISS $s"
   done
   ```

   - Write the list out literally (or use a bash array). **zsh does not word-split `$LIST`**, so
     `for s in $L` iterates once over the whole string and reports everything missing.
   - `scripts/fetch-images.sh --list` does **not** check existence; it only prints the names.
   - Every image `MISS` with `unauthorized` → a login problem, not missing images. Use a PAT, not
     the account password.

3. **Registry cleanup deletes old images — tags AND digests.** On 2026-10-26 nothing from
   2026-10-02 survived, not even the digests pinned by the deployment repo's promotion commit,
   while 2026-10-23 images were all present. Assume roughly three weeks of retention.

## 3. Rebuilding a commit WITHOUT deploying it

Push a release tag at the commit. `PIPELINE_TYPE=release` builds and pushes every image (as
`ALL-x.y.z` and `sha-<sha8>`) and has **no promote/verify jobs**, so the cluster is untouched.
(`promote-dev`/`verify-dev` run only for `dev`; `promote-prod` only for `v*` tags.)

```bash
git tag ALL-26.10.2 <commit> && git push origin ALL-26.10.2
```

Traps, in the order you meet them:

| Trap | What to do |
|---|---|
| **Tag grammar** — `validate-release-tag` enforces `<SVC>-<M>.<m>.<p>`, no leading zeros (`packages/utils/src/version-grammar.ts`). `ALL-2610.02` and `ALL-26.10.02` both fail. | Use e.g. `ALL-26.10.2` (date-style, valid semver). |
| **`publish-sdk` runs automatically on every `ALL-` tag** and publishes the SDK to GitHub Packages — forbidden from CI (SDK releases are local only). | Cancel it the moment the pipeline exists, in **every** pipeline you start on that tag (MCP `cancel_pipeline_job`). It sits in `created` until tests finish, so there is time — but do not forget it. |
| **Old commits fail today's tests** (test images have moved on: missing modules, duplicate Prometheus collectors, runner timeouts). Builds come after the test stage, so they get skipped. | Cancel that pipeline; start a new one on the same tag with `SKIP_TESTS=true` (MCP `create_pipeline` with `variables`). |
| **Two tag pipelines at once fight over the uv cache lock** — `nlp-gpu` failed with `Timeout (300s) when waiting for lock … llama-cpp-python`. | Run one rebuild at a time. |
| **`nlp-gpu` can exceed the 90-min job limit** compiling `llama-cpp-python` with CUDA from source. | Expect it; rebuild `nlp-gpu` alone later if you need it. Jobs in tag pipelines were "not retryable" via the API. |
| `scan-*` jobs fail (Trivy findings on old images). | Harmless — the image is already pushed. |

Changelog / SBOM / signing jobs also run on `ALL-` tags; they stay inside GitLab and are fine.

## 4. Open the LAN relay (no firewall change)

Two tiny TCP relays: one in LXC 101 (workstation-side → registry), one on the Mac bound to
`127.0.0.1`, so Docker treats the registry as localhost and allows plain HTTP with **no
`insecure-registries` edit**.

**Access to pve-node1:** the Proxmox MCP container's tunnel key —
`docker exec proxmox-mcp-plus ssh -i /run/secrets/proxmox_mcp_tunnel root@host.docker.internal …`.
This needs the owner's explicit OK each time (it is root on the hypervisor). The MCP's own
`execute_container_command` may fail with a DNS error; the tunnel key still works. The remote
login shell is zsh — push multi-line logic as a script (`bash -s < file`) rather than quoting it.

Relay script (`relay.py`, stdlib only — `python3` exists in LXC 101 and on the Mac):

```python
import socket,sys,threading
lp,th,tp,bind=int(sys.argv[1]),sys.argv[2],int(sys.argv[3]),(sys.argv[4] if len(sys.argv)>4 else '0.0.0.0')
def pipe(a,b):
    try:
        while (d:=a.recv(262144)): b.sendall(d)
    except Exception: pass
    finally:
        for s in (a,b):
            try: s.shutdown(socket.SHUT_RDWR)
            except Exception: pass
s=socket.socket(); s.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1); s.bind((bind,lp)); s.listen(64)
while True:
    c,_=s.accept(); u=socket.create_connection((th,tp))
    threading.Thread(target=pipe,args=(c,u),daemon=True).start(); threading.Thread(target=pipe,args=(u,c),daemon=True).start()
```

Steps:

```bash
# a) copy the script to the hypervisor, then into LXC 101 — keep it in /root (LXC /tmp gets wiped)
docker cp relay.py proxmox-mcp-plus:/tmp/relay.py
docker exec proxmox-mcp-plus sh -c 'scp -i /run/secrets/proxmox_mcp_tunnel /tmp/relay.py root@host.docker.internal:/root/hope-relay.py'
#    on the hypervisor:
pct push 101 /root/hope-relay.py /root/hope-relay.py
pct exec 101 -- setsid -f sh -c "python3 /root/hope-relay.py 15050 10.10.1.110 5050 >/root/hope-relay.log 2>&1"
#    (the ssh session may hang until it times out — the relay is up anyway; verify:)
nc -z -G3 192.168.68.113 15050 && echo lxc-relay-up

# b) Mac side — run it as a tracked background process, not a loose nohup (a session restart kills those)
python3 -I relay.py 5055 192.168.68.113 15050 127.0.0.1
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:5055/v2/   # 401 = registry answering

# c) log in to the relay address (the keychain entry for registry.taphuynh.dev does NOT carry over)
docker login 127.0.0.1:5055        # user: your GitLab username, password: PAT with read_registry
```

"Connection refused" on `docker login` = a relay died (check both ports again).

## 5. Download

```bash
scripts/fetch-images.sh -t sha-<sha8> --registry 127.0.0.1:5055 --gzip [service ...]
```

- **Always pass `--registry 127.0.0.1:5055`.** Without it the script auto-detects, and when the
  LAN registry is unreachable from the Mac (it always is) it **silently falls back to the
  Cloudflare tunnel** with only a yellow `note`.
- Use `-t sha-<sha8>` — present on every build. List services explicitly to skip ones that
  failed to build; a missing tag is skipped with a warning, which is easy to miss.
- Output: `image-bundles/<tag>/` (gitignored) with `<service>.tar.gz`, `SHA256SUMS`,
  `bundle.json`. Services go in `services.json` order — `vllm` is last, so "where is vllm?"
  usually means "not there yet".
- **Disk:** a full set is ~24–28 GB compressed; the docker store holds the uncompressed pull
  meanwhile (free space dropped 111 → 45 GiB during one set). Run sets **one at a time**, and
  between sets remove the pulled images:

  ```bash
  docker images --format '{{.Repository}}:{{.Tag}}' | grep ':sha-<sha8>$' | xargs docker rmi
  docker image prune -f
  ```

  Docker Desktop hands the space back to macOS gradually (minutes), not instantly.
- **Disk is the binding constraint, not bandwidth** (measured 2026-09-21): uncompressed `docker save` tars run about 3.5x the registry (compressed) size (16.3 GiB of manifests came to about 50 GiB of tars, on top of the docker layer store). Gzip finished tarballs as they land (skip any file `lsof` shows open) and prune pulled images between batches. If you compress after the script ran, regenerate `SHA256SUMS` and `bundle.json#images[].file`, which otherwise disagree with the files on disk. `vllm` (about 25 GB raw) overflows save-then-gzip: stream it with `docker save --platform linux/amd64 <image> | gzip -1 > vllm.tar.gz` and pull with the same `--platform`. A full disk crashes the container runtime on the workstation (seen 2026-11-10).
- Load on the target: `for f in image-bundles/<dir>/*.tar.gz; do docker load -i "$f"; done`

## 6. Clean up (revert everything)

| Where | Remove |
|---|---|
| Mac | stop the relay process; `docker logout 127.0.0.1:5055`; pulled `127.0.0.1:5055/*` images; local copies of `relay.py` |
| LXC 101 | `pkill -f hope-relay.py` (run it via `pct exec 101 -- pkill …` directly — inside `sh -c "…"` the pattern matches the shell itself); `rm /root/hope-relay.py /root/hope-relay.log` |
| pve-node1 | `rm /root/hope-relay.py /tmp/relay.py` |
| `proxmox-mcp-plus` | `docker exec -u root proxmox-mcp-plus rm -f /tmp/relay.py` (needs `-u root`); `ssh-keygen -R host.docker.internal` inside it if the run added a known_hosts entry (use `-o UserKnownHostsFile=/dev/null` to avoid adding one) |
| Firewall | nothing — this procedure never changes it |

Verify: `nc -z 192.168.68.113 15050` and `nc -z 127.0.0.1 5055` both refuse.

Keep: the bundles, and any `ALL-` tags you pushed (they name the rebuilt images).

## Related

- `scripts/fetch-images.sh` — the downloader (`--help`)
- `.gitlab-ci.yml` (PIPELINE_TYPE rules), `.gitlab/ci/{build,deploy,publish}.yml`
- `docs/operations/versioning.md` — tag grammar and what each tag builds
