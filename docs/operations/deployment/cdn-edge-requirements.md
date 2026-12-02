# HOPE Edge / CDN Requirements — Strong ETag Preservation

## Summary

- Any CDN/WAF/proxy in front of HOPE must not weaken the strong `ETag: "<n>"` the gateway emits, or every versioned (If-Match) write breaks.
- Code-side mitigations exist (§3a): the gateway adds `Cache-Control: no-transform` to every ETag response and the admin console unwraps a `W/` prefix. The edge rule in §4 is defence in depth for proxies that ignore `no-transform`, and the only protection for the `@arcaai/vox` SDK, which does not unwrap.
- Last verified: 2026-11-30 against hope-v2@dev-2.3 (code references only). The edge behaviour itself (Cloudflare rewriting, the §5 test) was NOT re-run: it needs a logged-in browser session on the live zone.
- Applies to every environment with an edge in front. Dev: Cloudflare Tunnel (`cloudflared` in `hope-v2-dev`; hostnames in `hope-v2-deployment` → `docs/exposure-and-access.md`). Start at §4 for the rule, §5 to test it.

> Local development and in-cluster traffic are unaffected, which is why this class of failure only shows up *after* a deploy.
> Hostnames below use `<console-host>` / `<zone>` placeholders. Whether the §4 rule is applied on any zone is **unknown**; treat
> [§5](#5-verification) as the acceptance test.

Contents: [1 Why](#1-the-one-thing-to-understand) · [2 Symptoms](#2-how-it-manifests) · [3 Mechanism](#3-the-mechanism) · [4 Configuration](#4-required-configuration) · [5 Verification](#5-verification) · [6 Respect Strong ETags](#6-why-respect-strong-etags-is-not-the-fix) · [Known gaps](#known-gaps)
See also: [deployment/README.md](README.md) · [`05-nestjs-api.md`](../../../.claude/rules/05-nestjs-api.md)

---

## 1. The one thing to understand

**HOPE's optimistic concurrency control is built on RFC 7232 *strong* validators, and the API
rejects weak ones by design.** Any intermediary that rewrites `ETag: "7"` into `ETag: W/"7"`
does not degrade OCC — it disables every versioned write in the product.

Cloudflare rewrites strong ETags to weak whenever it compresses or otherwise transforms a response
body. That is correct HTTP behaviour on Cloudflare's part: the bytes it returns are no longer
byte-identical to what the origin produced, so a strong validator would be a lie. The mismatch is
on our side — HOPE uses the ETag to carry a **row version number**, not a byte-hash, so the
weakening destroys information the API depends on while being technically well-behaved.

This is a **deployment-topology requirement, not a bug in an individual screen.** Any host that
fronts either the admin console's BFF proxy or the gateway itself must be configured so HOPE's
responses reach the client untransformed.

---

## 2. How it manifests

The two client families fail *differently*, and neither symptom points at the CDN. Recognising
these is the fastest path to diagnosis:

| Client | Symptom | Why |
|---|---|---|
| **Admin console** | **Silent.** The Save button is permanently disabled. No error, no toast, no network request — nothing to inspect in DevTools. | The console defensively discards weak ETags (historical behaviour; `normalizeEtag()` in `apps/admin-console/src/shared/api/http.ts:153` now unwraps `W/` instead, see §3a), leaving `etag = null`; OCC forms gate their submit button on `!etag` (e.g. `apps/admin-console/src/features/playground-dna-style/components/my-style-card.tsx`). |
| **`@arcaai/vox` browser SDK** | **Loud.** `400 Bad Request` — `Invalid If-Match header: W/"7". Expected a strong validator…` | `AgenticClient.getWithEtag` (`packages/agentic-sdk-v2/src/core/AgenticClient.ts:655`) returns the header verbatim (no `W/` unwrapping) and replays it as `If-Match`; the gateway rejects it. |

Both are indistinguishable from an application bug, and both reproduce **only** through the CDN —
the same build works locally. If you are chasing a "works locally, fails deployed" report on any
edit form, check [§5](#5-verification) *before* reading application code.

---

## 3. The mechanism

Observed live through a Cloudflare-fronted console on 2026-08-11 (before §3a existed):

1. **The gateway emits a correct strong validator.** `ETagInterceptor` renders `ETag: "<n>"` from
   any response body carrying a positive-integer `version`
   (`apps/api/src/interceptors/etag.interceptor.ts`). Confirmed by reading the *compiled*
   interceptor on the running pod, not just the source.
2. **The BFF proxy forwards it unchanged.** `etag` is on the response-header allowlist
   (`FORWARDED_RESPONSE_HEADERS` in `apps/admin-console/src/server/hope-proxy.ts:74`, which now also forwards `cache-control`).
3. **Cloudflare compresses and weakens it.** The browser receives `etag: W/"5"` with
   `content-encoding: zstd`, `server: cloudflare`, `cf-cache-status: DYNAMIC`. The value is
   literally the origin's `"5"` with `W/` prepended — Cloudflare's documented transformation.
4. **The write is now impossible.** Either the client drops the token (console) or the gateway
   rejects it (SDK). `extractExpectedVersion` matches `/^"(0|[1-9][0-9]*)"$/` and throws `400` on
   anything weak — deliberately, and documented in its own behaviour table
   (`apps/api/src/decorators/expectedVersion.decorator.ts`, `STRONG_VALIDATOR_RE` at line 12).

Confirmed with a non-mutating probe (rejected at the param decorator, before the service or any
transaction runs):

```
PATCH /api/hope/admin/prompt-templates/<id>   If-Match: W/"5"
→ 400  Invalid If-Match header: W/"5". Expected a strong validator of the form "<positive integer>" (RFC 7232 §3.1).
```

### 3a. Code-side mitigations (read from source, not re-tested through an edge)

- **Gateway**: `ETagInterceptor` appends `Cache-Control: no-transform` to every response that carries an ETag
  (`apps/api/src/interceptors/etag.interceptor.ts`, RFC 9110 requires a compliant proxy not to transform, so it
  need not weaken the validator). Express's automatic weak ETag is disabled (`app.set('etag', false)` in `main.ts`).
- **Admin console**: `normalizeEtag()` strips a leading `W/` so the row-version tag still works through a proxy that
  ignores `no-transform` (the proxy forwards `etag` and `cache-control`).
- **Not covered**: the `@arcaai/vox` SDK and any other direct API client still replay the header as received, so a
  proxy that compresses and ignores `no-transform` still breaks them. That is why §4 stays required for any host
  that publishes the gateway.

**Blast radius.** Not one screen — every OCC-guarded surface behind the affected host. A
department detail read returns `W/"1"` just as a prompt template returns `W/"5"`. In the admin
console alone that is every feature module performing `patchWithEtag`/`putWithEtag` writes
(`grep -rl "patchWithEtag\|putWithEtag" apps/admin-console/src/features`).

---

## 4. Required configuration

**Recommended defence in depth: disable compression for HOPE's API traffic on every Cloudflare-fronted HOPE hostname.**
Compression Rules are available on **all Cloudflare plans**, so this needs no plan upgrade.

### Dashboard

`<zone>` zone → **Rules** → **Overview** → **Create rule** → **Compression Rule**

| Field | Value |
|---|---|
| Rule name | `No compression for HOPE BFF (preserve strong ETags)` |
| Expression (use the **Editor**, not the visual builder) | `http.host eq "<console-host>" and starts_with(http.request.uri.path, "/api/hope/")` |
| Compression options | **Disable compression** |

`starts_with()` is a standard Rules-language function with no plan restriction.

### API

The phase is `http_response_compression`. Take `{zone_id}` from the zone's Overview page.

```bash
curl -X POST "https://api.cloudflare.com/client/v4/zones/{zone_id}/rulesets" \
  -H "Authorization: Bearer $CF_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "HOPE BFF compression",
    "kind": "zone",
    "phase": "http_response_compression",
    "rules": [{
      "action": "compress_response",
      "action_parameters": { "algorithms": [{ "name": "none" }] },
      "expression": "http.host eq \"<console-host>\" and starts_with(http.request.uri.path, \"/api/hope/\")",
      "description": "Preserve strong ETags for optimistic concurrency"
    }]
  }'
```

If the zone already has an `http_response_compression` ruleset, this `POST` conflicts — `PATCH`
the existing entrypoint instead of creating a second one.

### Scope: which hostnames need this

- **`<console-host>` → `/api/hope/*`** — the admin console's BFF proxy (`/api/hope/` is the console's catch-all proxy path, `apps/admin-console/src/app/api/hope/[...path]/route.ts`).
- **Any host that publishes the gateway (`/api/v1/*`) directly** — required the moment one exists.
  The `@arcaai/vox` SDK drives the same `getWithEtag` → `patchWithIfMatch` OCC pattern, so a
  publicly-proxied gateway breaks every SDK optimistic-locking write with a `400`. Dev publishes
  the gateway on its own hostname (`hope-v2-deployment` → `docs/exposure-and-access.md`), so the equivalent rule (path `/api/v1/`) applies there and to
  every environment that exposes the gateway.
- **Any new environment** (staging/prod, or a customer-facing domain registered in `TenantAllowedOrigin`) inherits this requirement.

Whether the rule exists on the dev zone today is Not verified (Cloudflare dashboard not read).

**Cost of disabling compression** is negligible here: these are small JSON admin payloads on a
low-traffic internal surface. Do not widen the rule to the whole host to "keep it simple" — that
would drop compression for the Next.js asset bundles too.

---

## 5. Verification

Apply the rule, then confirm from a browser logged into the console (no redeploy is needed — this
is a per-response header, it takes effect immediately):

```js
// DevTools → Console, on any admin-console page
// <id> = any prompt-template id visible in the console (ids differ per environment)
const r = await fetch('/api/hope/admin/prompt-templates/<id>');
console.log({ etag: r.headers.get('etag'), enc: r.headers.get('content-encoding') });
```

**Pass**: `etag: "5"` (no `W/` prefix) and `enc: null`.
**Fail**: `etag: W/"5"` and/or `enc: "zstd"` — the rule did not match; re-check the expression's
hostname and path prefix.

Then confirm the user-visible behaviour, which is the thing that actually matters:

1. Open any record with an edit form (Prompt templates → Templates → pick any row).
2. The **Save changes** button must be **enabled**.
3. Make a trivial edit and save — expect `200`, not `400`/`412`/`428`.

(With the §3a mitigations the console may now save even through a weakening edge; the `etag`/`enc` check above is
still the correct test of the edge itself, and the only test relevant to SDK clients.)

A `412` on that last step is *not* a regression of this issue: it means OCC is working and the row
genuinely moved under you. Reload and retry.

---

## 6. Why "Respect Strong ETags" is not the fix

The obvious-looking setting is a trap. Cloudflare's Cache Rules expose **Respect Strong ETags**,
and most search results point at it. It does not solve this:

- Per Cloudflare's own documentation, even with the setting enabled it **still** converts strong
  ETags to weak "in situations where the visitor's compression preference differs from the origin
  server's" — which is precisely our case.
- It is a *cache*-oriented setting, and HOPE's API responses are `cf-cache-status: DYNAMIC`
  (uncached). The weakening we observe comes from compression, not from cache storage.
- It has real collateral: enabling it **automatically disables Rocket Loader, Email Obfuscation,
  and Automatic HTTPS Rewrites** across the zone.

Disable compression instead ([§4](#4-required-configuration)).

---

## Known gaps

| Gap | Consequence |
|---|---|
| Whether the [§4](#4-required-configuration) rule is applied on any zone is unknown; the fix was never verified end-to-end | Console writes are protected by the §3a code mitigations; SDK writes through a compressing edge are not. [§5](#5-verification) is an untested acceptance procedure until someone runs it. |
| The fix lives entirely in edge configuration, outside this repo and outside GitOps | Nothing in CI, Kustomize, or Argo asserts it. A zone-config change, a new hostname, or a migration to another CDN silently reintroduces the breakage for SDK clients with no failing test. |
| No automated regression test asserts a strong ETag survives the edge | This was found by manual browser inspection. An e2e assertion on `etag` not starting with `W/` against a deployed environment would catch a recurrence; none exists. |
| The zone's Cloudflare plan was not confirmed | Immaterial for the prescribed fix (Compression Rules are on all plans), but relevant if someone later reaches for an Enterprise-only setting. |
| Hostnames were never enumerated authoritatively | The current public hostnames are listed in `hope-v2-deployment` → `docs/exposure-and-access.md`; confirm against the Cloudflare DNS list when adding environments. |

---

## Related

- [`README.md`](./README.md) — CI-side promotion mechanics (cluster deploy/rollback runbooks are in `hope-v2-deployment`)
- Deployment repo `docs/exposure-and-access.md` — which hostnames the `hope-v2-dev` tunnel publishes
- [`.claude/rules/05-nestjs-api.md`](../../../.claude/rules/05-nestjs-api.md) — §Optimistic Concurrency: the `_version` → `ETag` → `If-Match` → `updateWithVersion` chain this document protects
- Cloudflare docs: [ETag headers](https://developers.cloudflare.com/cache/reference/etag-headers) · [Compression Rules](https://developers.cloudflare.com/rules/compression-rules/) · [Compression Rules settings](https://developers.cloudflare.com/rules/compression-rules/settings/) · [Create via API](https://developers.cloudflare.com/rules/compression-rules/create-api/) · [Rules language functions](https://developers.cloudflare.com/ruleset-engine/rules-language/functions/)
