# Traefik on the dev cluster: review against Traefik v3.6 / k3s best practice

## Summary
- Routing objects (`hope-api` IngressRoute, dial transport, retry, scoped passive health check) match Traefik guidance and the lab evidence; no change needed there.
- The gaps are in the bundled Traefik's own static config, which nobody owns yet: `readTimeout` 60 s is still the default (cuts slow uploads, maybe long streams), no access log, Traefik metrics are not scraped, and the k3s Service publishes :80/:443 on the node's LAN address (verified live 2026-11-30), which skips Cloudflare and lets a caller forge `CF-Connecting-IP`.
- Traefik 3.6.9 is in a line the vendor says is no longer maintained (per the CVE-2026-88012 advisory). That CVE needs HTTP/3, which is off here.
- **Applied 2026-11-30 (owner: "apply the Traefik 'do now' fixes to dev")**, deployment `fdbc150`: T-1 (`readTimeout` 600 s) and T-4 (Service `ClusterIP`; svclb gone, node :80 refused) through `deployment/k8s/out-of-band/traefik-helmchartconfig-dev.yaml`, applied by hand on VM 200; T-3 `RATE_LIMIT_TRUSTED_PROXIES=10.42.0.0/16` in `overlays/dev` (Argo). Follow-up `7f29344`: with ClusterIP, Traefik publishes `traefik.kube-system.svc.cluster.local` on Ingress status (`publishedService` off, `ingressendpoint.hostname` set); an empty status had held Argo at Progressing. T-2 checked 2026-11-30: PASS (`T-2-traefik-stream-timeouts.md`). Open: the "soon" rows.

Scope: deployment repo `main` (`deployment/k8s/base/ingress.yaml`, `base/cloudflared.yaml`, `overlays/dev/kustomization.yaml`, `argocd/appproject-dev.yaml`), live Traefik args as stated 2026-11-30, gateway source in `hope-v2` `dev-2.3`. Live facts for T-3, T-4, T-8 and the chart version were checked on the cluster on 2026-11-30 (below); the rest are from the repo and the docs.

## 1. Findings

| ID | Area | Current | Risk on THIS cluster | Recommendation | Where | Priority |
|---|---|---|---|---|---|---|
| T-1 | Entrypoint `readTimeout` vs uploads | Not set, so the v3 default applies: **60 s for reading the whole request, body included** (Traefik docs). `writeTimeout` 0, `idleTimeout` 180 s | Batch audio uploads (E-17 T2-R2: 100 MB files) that take more than 60 s between cloudflared and Traefik are cut, and the client sees 502/connection reset. A client on a slow link hits this first. Unknown: how far Cloudflare and cloudflared buffer the body (UNVERIFIED) | Set `web` and `websecure` `respondingTimeouts.readTimeout` to a bounded value above the largest upload, e.g. `600s`. Prefer that to `0`: Cloudflare already shields slow clients, but a LAN caller (T-4) does not | HelmChartConfig `ports.web.transport.respondingTimeouts.readTimeout` (+ websecure) | **Do now** |
| T-2 | `readTimeout` vs SSE / WebSocket | Same 60 s deadline. Heartbeats: SSE every 15 s (`workflow-sandbox-stream.service.ts:12`), STT WS ping `wsPingIntervalMs` | **UNVERIFIED.** Go's `ReadTimeout` is a connection deadline, and Go's hijack docs say the caller must clear it. Community reports describe WS/TCP connections dropped at exactly 60 s after the v2.11.2/v3 default change. Lab E-5/E-18 sessions resumed after closes, so a cut at 60 s may have been hidden by resume | Live check: hold one SSE stream and one `/ws/stt/stream` session for more than 3 minutes through `api-dev.taphuynh.dev` and watch for a close near 60 s. If one shows up, T-1's raised value fixes it, and the resume path stops paying for it | Live test, then T-1 | **Done 2026-11-30: PASS** (`T-2-traefik-stream-timeouts.md`). Streams with a heartbeat lived past 12 min. Idle streams are cut at about 125 s at the edge, not by Traefik |
| T-3 | Forwarded headers / real client IP | No `forwardedHeaders.trustedIPs`. Traefik trusts no `X-Forwarded-*`, so it overwrites `X-Forwarded-For` with the cloudflared pod. The gateway ignores XFF on purpose and reads `CF-Connecting-IP` only when the socket peer is in `RATE_LIMIT_TRUSTED_PROXIES` (`apps/api/src/main.ts:239`, `config/env.descriptors.ts:147`) | Rate limits and audit are correct only if `RATE_LIMIT_TRUSTED_PROXIES` holds the Traefik pod CIDR in dev. It is not in the deployment repo (UNVERIFIED: may be in `hope-secrets`). If it is empty, every caller shares the Traefik pod's rate-limit bucket. Traefik's own logs (T-6) would show the cloudflared IP as `ClientHost` | (a) Confirm `RATE_LIMIT_TRUSTED_PROXIES` in the live api env = k3s pod CIDR (default `10.42.0.0/16`). (b) Optional: `forwardedHeaders.trustedIPs: [10.42.0.0/16]` on `web`, so XFF carries cloudflared's client value into Traefik logs. Do not move the gateway to XFF: `CF-Connecting-IP` is still the right header | (a) live env / `hope-secrets`. (b) HelmChartConfig `ports.web.forwardedHeaders` | (a) **Do now**, (b) soon |
| T-4 | Second front door on the LAN | k3s Traefik Service defaults to `LoadBalancer`. ServiceLB (klipper) then binds :80/:443 on the node address (UNVERIFIED live: `kubectl -n kube-system get svc traefik`, `get ds -l svccontroller.k3s.cattle.io/svcname=traefik`) | Anyone who can route to the node gets every hostname without Cloudflare (or Cloudflare Access, where it is set). They can also send their own `CF-Connecting-IP`, which the gateway trusts because the socket peer is Traefik (T-3). This is the NodePort argument of `docs/exposure-and-access.md` §1, one layer up | cloudflared reaches Traefik through `traefik.kube-system.svc.cluster.local:80` (`base/cloudflared.yaml:119`), so `ClusterIP` costs nothing. Set the Service type to ClusterIP. Check that nothing on the LAN uses `10.10.1.10:80` first | HelmChartConfig `service.spec.type: ClusterIP` (chart v40+, June 2026 k3s releases; older charts use `service.type`, check the bundled chart version) | **Do now** after the check |
| T-5 | Retry middleware and POST replay | `hope-api-retry`: `attempts: 3`, `initialInterval: 100ms` (`base/ingress.yaml:290`), on both api routes | v3.6 docs: retries happen only when the backend does not answer, and "as soon as the server answers… regardless of the response status" they stop. Lab: SIGKILL mid-POST gave 502, no retry, 0 duplicates in 476 rows (deployment-guide §failure table). A started WS or SSE stream is never replayed. The remaining risk is an upgrade: v3.8 docs add `retryNonIdempotentMethod` (default false), `status`, `maxRequestBodyBytes` (2 MB) and `disableRetryOnNetworkError`, so the semantics change on upgrade (version of change UNVERIFIED) | Keep as is. When Traefik is upgraded (T-9), re-read the retry page for the new version. Do not add `status` retries: the gateway's 503s are deliberate. Do not set `retryNonIdempotentMethod`. Creating POSTs still need idempotency keys | none now. Upgrade checklist | Soon (with T-9) |
| T-6 | Access logs | Off in dev. The lab ran a JSON access log HelmChartConfig (`overlays/lab-multinode/w7/e18/traefik-accesslog.yaml`) that drops all headers and `RequestPath` (the WS URL carries the stream ticket) | No record of which backend took a request, retry counts or Traefik-generated 502/503s (`no available server`). That record is what proved the lab findings | Port the lab config as is (headers drop by default in v3.6). Keep `RequestPath` dropped. Add `filters` (`statusCodes: ["400-599"]`, `retryAttempts: true`, `minDuration`) if volume matters. Alloy already ships kube-system stdout? UNVERIFIED: check Alloy's namespace scope | HelmChartConfig `logs.access` | Soon |
| T-7 | Metrics | `--metrics.prometheus=true` on entrypoint `metrics` :9100. The Prometheus `kubernetes-pods` job is `own_namespace: true` (`base/prometheus/prometheus.yml:482`), so kube-system Traefik is not scraped | No `traefik_service_requests_total`, retry or open-connection metrics. The cloudflared origin-error alert (`platform.rules.yml:1340`) has no Traefik-side partner | Add a static scrape job for the Traefik pod or a metrics Service (`metrics.prometheus.service.enabled: true` in chart values). Check the NetworkPolicy allows Prometheus to reach kube-system :9100 | `base/prometheus/prometheus.yml` (Argo) + HelmChartConfig | Soon |
| T-8 | Dashboard / API exposure | `--api.dashboard=true`, no `--api.insecure`. The repo has no IngressRoute to `api@internal`. Entrypoint `traefik` :8080 is not in the chart's Service by default | Without `insecure`, Traefik serves the dashboard only through a router to `api@internal` (v3.6 docs), so through cloudflared it is NOT reachable unless such a router exists. UNVERIFIED live: `kubectl get ingressroute -A` for `api@internal` (the chart's `ingressRoute.dashboard.enabled`). `:8080` (ping) is reachable pod-to-pod only | Keep the dashboard unpublished. For dev use `kubectl -n kube-system port-forward deploy/traefik 8080` with `api.insecure` left off, or set `api.dashboard: false`. Never route it through the tunnel without Cloudflare Access + basicAuth | HelmChartConfig `ingressRoute.dashboard.enabled: false` (explicit) | Soon (verify) |
| T-9 | Version / support | `rancher/mirrored-library-traefik:3.6.9`, bundled with k3s v1.34.5 | The CVE-2026-88012 advisory (HTTP/3 ignores `respondingTimeouts`, fixed in 3.7.12) says v3.0–v3.6 are no longer maintained. Not exploitable here (no HTTP/3 entrypoint), but future fixes will not reach 3.6 | Upgrade with k3s: take a k3s patch that bundles Traefik 3.7.12 or later, rather than pinning `image.tag` in HelmChartConfig, which drifts from k3s's chart. Re-run the E-18 passive-health-check behaviour (`crd/kubernetes_http.go` active-check limit, ≥500 counting) after the upgrade | k3s upgrade on VM 200 (infra runbook) | Soon |
| T-10 | Backend keep-alive race | `hope-api-dial` sets only `dialTimeout: 3s`. The Traefik default backend `idleConnTimeout` is 90 s (UNVERIFIED for 3.6; documented default for `forwardingTimeouts.idleConnTimeout`). The gateway closes idle sockets at `keepAliveTimeout = 65 s` (`apps/api/src/main.ts:495`) | When the proxy keeps idle upstream connections longer than the upstream does, it sometimes reuses a socket the gateway just closed, and you get an occasional 502 on an idle-then-busy pattern. Such a failure comes after the request was written, so the retry does not cover it | Set `idleConnTimeout: 60s` on `hope-api-dial` (below 65 s). This also shrinks the known gap noted in `ingress.yaml:70` (a request on an open keep-alive connection to a dead pod) | `base/ingress.yaml` ServersTransport (Argo) | Soon |
| T-11 | TLS cloudflared → Traefik | Plain HTTP to `:80` (`web`). TLS ends at the Cloudflare edge (`docs/cloudflare-tunnel.md` §2). The `hope-api` route also lists `websecure`, which is unused through the tunnel | In-cluster hop on one node. Acceptable for dev. Cluster traffic carries PHI in staging/prod | Dev: keep, and keep `websecure` on the route (harmless). Staging/prod: either NetworkPolicy so only cloudflared (and Prometheus) reach Traefik, or TLS to Traefik with an internal-CA cert and cloudflared `originRequest.caPool`. The NetworkPolicy is the cheaper of the two | `deployment/k8s/out-of-band/` NetworkPolicy, or cert-manager + cloudflared config | Staging/prod |
| T-12 | Ingress + IngressRoute mixing | 5 `networking.k8s.io` Ingresses + 2 IngressRoutes, both providers on | Not a problem in itself: one router table. The only collision is on the same host. `hope-minio-presigned` sets `priority: 1000` over the console Ingress, which is correct. The cost is that an Ingress cannot reference Middlewares or transports without `<ns>-<name>@kubernetescrd` annotations, which the overlay has to re-prefix (the MinIO transport already shows it, `overlays/dev/kustomization.yaml:149`) | No migration needed. Convert a host to IngressRoute only when it needs a Traefik feature (as `hope-api` did). Keep Gateway API out until there is a reason | — | Only for staging/prod |
| T-13 | Rate limiting, buffering, security headers | None at Traefik. Rate limits are in the gateway (`TieredThrottlerGuard`, Redis-backed, tiered) | Traefik `rateLimit` would key on the source IP (= cloudflared) unless `sourceCriterion.requestHeaderName: CF-Connecting-IP` is set. The `buffering` middleware would break SSE/WS streaming and upload spooling | Do not add Traefik rate limiting or buffering to `hope-api`. Optional: a coarse `inFlightReq` per host as a backstop in prod. Security headers: let Cloudflare (HSTS) and the apps set them. If added at Traefik, a `headers` Middleware only on the admin hosts | Middleware in `base/ingress.yaml` | Only for staging/prod |
| T-14 | Graceful drain | Gateway preStop 10 s + grace 60 s, readiness 2 s × 1. Traefik itself: one replica, chart defaults | Endpoint removal reaches Traefik within the preStop window, so it matches the k8s guidance. A Traefik restart (k3s upgrade or restart) closes every live socket at once, and clients resume, as E-9 showed for the VIP move | Dev: accept it. Prod: 2+ Traefik replicas, a PDB, and `entryPoints.*.transport.lifeCycle.graceTimeOut` at least as long as the WS drain | HelmChartConfig (prod) | Only for staging/prod |
| T-15 | Where Traefik config lives | No HelmChartConfig in dev. The lab one was `kubectl apply`. Rule 09: Traefik is a prerequisite Argo does not manage, and lasting changes go through Git | A `kubectl`-only HelmChartConfig is unreviewed drift with no record | Commit it as `deployment/k8s/out-of-band/traefik-helmchartconfig-dev.yaml` (the sanctioned hand-applied directory), apply with `kubectl apply`, and list it with the other prerequisites in `docs/deployment-runbook.md`. Do not also drop a copy in `/var/lib/rancher/k3s/server/manifests/`: two sources fight. Do not edit `traefik.yaml` there, because k3s rewrites it on start. Argo-managing it would need a kube-system destination and the `helm.cattle.io` kind in the AppProject, which is a wider grant than this deserves | out-of-band dir | **Do now** (with T-1/T-4) |

Related lab-proven items that stay as they are: `hope-api-dial` 3 s dial (OD-W7-37), retry (OD-W7-39), passive health check scoped to the STT WS route only (OD-W7-41/43, lab caveat #94). Active `healthCheck` is rejected for non-ExternalName Services in 3.6.9.

**Live facts, checked 2026-11-30 on VM 200:** T-4 confirmed: `kube-system/traefik` is `LoadBalancer`, ingress IP `10.10.1.10`, `web:80`→nodePort 32178, `websecure:443`→30726, pod `svclb-traefik-*` Running. T-3 confirmed: `RATE_LIMIT_TRUSTED_PROXIES` is in neither the hope-api env nor any `hope-v2-dev` ConfigMap, so `resolveClientIp` keys every caller on the Traefik pod address (one shared bucket); it may still be absent from `hope-secrets`, which was not read. T-8 confirmed: no IngressRoute anywhere references `api@internal`. Bundled chart: `traefik-39.0.201+up39.0.2.tgz`; no HelmChartConfig exists. Still to check: whether SSE/WS survive past 60 s (T-2), cloudflared `originRequest` settings, Alloy coverage of kube-system.

## 2. Proposed HelmChartConfig (sketch, out-of-band, not applied)

```yaml
# deployment/k8s/out-of-band/traefik-helmchartconfig-dev.yaml
# Applied by hand: kubectl apply -f ... (k3s helm-controller re-renders kube-system/traefik).
# Only ONE HelmChartConfig named traefik may exist: merge, never add a second.
apiVersion: helm.cattle.io/v1
kind: HelmChartConfig
metadata:
  name: traefik
  namespace: kube-system
spec:
  valuesContent: |-
    service:
      type: ClusterIP              # T-4. The bundled chart is 39.0.2 (`service.type`); chart v40+ moves it to `service.spec.type`
    ports:
      web:
        transport:
          respondingTimeouts:
            readTimeout: 600s      # T-1: >= the largest upload at the slowest accepted rate
        forwardedHeaders:
          trustedIPs: ["10.42.0.0/16"]   # T-3b: k3s default pod CIDR (cloudflared pods). Confirm cluster-cidr
      websecure:
        transport:
          respondingTimeouts:
            readTimeout: 600s
    logs:
      access:                      # T-6, same as lab e18/traefik-accesslog.yaml
        enabled: true
        format: json
        fields:
          general:
            defaultmode: keep
            names:
              RequestPath: drop    # WS URL carries the single-use stream ticket
              ClientUsername: drop
          headers:
            defaultmode: drop
    metrics:
      prometheus:
        service:
          enabled: true            # T-7: a scrape target outside the pod
    ingressRoute:
      dashboard:
        enabled: false             # T-8: explicit
```

Chart key paths (`ports.<ep>.transport.respondingTimeouts`, `ports.<ep>.forwardedHeaders`, `service.spec.type`, `metrics.prometheus.service`) are from the upstream Traefik chart. Check them against the `values.yaml` of the chart bundled with this k3s version before applying (UNVERIFIED for the bundled version). After applying, compare the new Traefik pod args with the list in this doc's header.

## 3. Manifest snippets (Argo-managed, deployment repo)

T-10, `deployment/k8s/base/ingress.yaml` `hope-api-dial`:

```yaml
spec:
  forwardingTimeouts:
    dialTimeout: 3s
    idleConnTimeout: 60s   # below the gateway's keepAliveTimeout 65 s (apps/api/src/main.ts:495)
```

T-7, `deployment/k8s/base/prometheus/prometheus.yml` (a static job, like `hope-vault`):

```yaml
  - job_name: "traefik"
    kubernetes_sd_configs:
      - role: endpoints
        namespaces: { names: [kube-system] }
    relabel_configs:
      - source_labels: [__meta_kubernetes_service_name, __meta_kubernetes_endpoint_port_name]
        regex: traefik-metrics;metrics   # name created by metrics.prometheus.service; confirm live
        action: keep
```

(This needs RBAC for Prometheus to list endpoints in kube-system. Today its discovery is namespace-local. If that grant is unwanted, add a static target on the metrics Service DNS name instead.)

T-11 (staging/prod only), NetworkPolicy in kube-system: allow ingress to `app.kubernetes.io/name=traefik` on :8000 only from `app=cloudflared` pods in the env namespace, and on :9100 only from Prometheus.

## Sources
- Traefik entrypoints reference (respondingTimeouts, forwardedHeaders, proxyProtocol): https://doc.traefik.io/traefik/reference/install-configuration/entrypoints/
- Traefik v3.6 retry middleware: https://doc.traefik.io/traefik/v3.6/reference/routing-configuration/http/middlewares/retry/
- Traefik current (v3.8) retry middleware (new options): https://doc.traefik.io/traefik/reference/routing-configuration/http/middlewares/retry/
- Traefik v3.6 API and dashboard: https://doc.traefik.io/traefik/v3.6/reference/install-configuration/api-dashboard/
- Traefik v3.6 logs and access logs: https://doc.traefik.io/traefik/v3.6/reference/install-configuration/observability/logs-and-accesslogs/
- k3s networking services (HelmChartConfig, `service.spec.type` from chart v40): https://docs.k3s.io/networking/networking-services
- CVE-2026-88012 advisory (HTTP/3 timeouts, 3.6 line unmaintained): https://advisories.gitlab.com/golang/github.com/traefik/traefik/v3/CVE-2026-88012/
- readTimeout 60 s default change, community reports: https://community.traefik.io/t/tcp-readtimeout-and-minecraft-server/24082 , https://www.github.com/immich-app/immich/discussions/8872
- SSE behind proxies, heartbeat vs read timeout: https://mercure.rocks/docs/1.0/deployment/reverse-proxy
- Not fetched (from memory, marked UNVERIFIED in the table): Traefik ServersTransport `idleConnTimeout` default, cloudflared `originRequest` defaults, Cloudflare upload limit per plan.
